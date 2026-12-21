// Periodic field on a complete binary tree. Compile after grating_slab.
// A leaf is a uniform slice between two faces (including sample planes)
// or one of the two exterior radiation conditions. Nodes start at 1.
// At each node store R_top, R_bottom, T_down, T_up, in that order.
@group(0) @binding(0) var<storage, read> params: array<vec2f>;
@group(0) @binding(1) var<storage, read_write> tree: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> scratch: array<vec2f>;
@group(0) @binding(3) var<storage, read_write> longitudinal: array<vec2f>;
@group(0) @binding(4) var<storage, read_write> incoming: array<vec2f>;
@group(0) @binding(5) var<storage, read_write> status: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read> rows: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> coeff: array<vec2f>;

// Number the deepest leaves first, wrapping onto the preceding level.
// This preserves physical order for non-power-of-two stacks without padding.
fn leaf(index: u32, count: u32) -> u32 {
    let id = u32(params[3].x)+index;
    return select(id, id-count, id >= 2*count);
}

fn setup(local: u32, group: u32) {
    lane = local;
    nn = n*n;
    b = nn;
    h = 2*nn;
    u = 3*nn;
    z = 4*nn;
    t = 5*nn;
    aux = 6*nn;
    offset = group*(aux+3*n-local_size());
}

fn report() {
    if (lane == 0u) {
        atomicOr(&status[0], atomicLoad(&failed));
        atomicAdd(&status[1], 1u);
    }
}

@compute @workgroup_size(workgroup_size_x)
fn slices(@builtin(workgroup_id) group: vec3u, @builtin(num_workgroups) groups: vec3u,
          @builtin(local_invocation_index) local: u32) {
    let index = group.x;
    setup(local,index);
    let dst = leaf(index,groups.x)*4*nn;
    let y = params[0].x;
    if (index == 0u || index == groups.x-1u) {
        // R is the reflection seen from inside the stack. The top input
        // is the transmitted incident wave, the bottom input is zero.
        for (var p=lane; p<nn; p+=workgroup_size_x) {
            let q = 4u+4u*(p/n);
            let load = select(params[q+3], params[q+1], index==0u);
            let r0 = identity(p).x*divide(y*one-load,y*one+load);
            tree[dst+p] = r0;
            tree[dst+nn+p] = r0;
            tree[dst+2*nn+p] = identity(p);
            tree[dst+3*nn+p] = identity(p);
        }
        sync();
        report();
        return;
    }
    // Per-slice data: (k*d, first matching slice), interval limits, and
    // the two susceptibilities. Only solve each distinct section once.
    // The substrate need not match either medium in a patterned layer.
    let base = 4+4*n+4*index;
    if (local==0u) { decision = u32(params[base].y); }
    if (workgroupUniformLoad(&decision)!=index) { return; }
    let thickness = params[base].x;
    let interval = params[base+1];
    let outside = params[base+2];
    let inside = params[base+3];
    let tm = params[0].y != 0;
    // Compute both permittivity and reciprocal permittivity as offsets
    // from vacuum before applying the mask. In TM, invert the convolution
    // of 1/eps, which differs from the inverse convolution of eps.
    var inv_out = zero;
    var inv_in = zero;
    if (tm) {
        inv_out = divide(outside,one+outside);
        inv_in = divide(inside,one+inside);
    }
    // Fourier coefficients of the exterior of the centred interval.
    for (var m=lane; m<n; m+=workgroup_size_x) {
        let arg = 3.14159265359*f32(m);
        let width = interval.y-interval.x;
        var mask = 1.0-width;
        if (m != 0) { mask = -sin(arg*width)/arg; }
        let angle = arg*(interval.y+interval.x);
        put(aux+m,vec2f(mask,0));
        put(aux+n+m,vec2f(cos(angle),-sin(angle)));
    }
    sync();
    for (var p=lane; p<nn; p+=workgroup_size_x) {
        let i = p/n;
        let j = p%n;
        let m = max(i,j)-min(i,j);
        let phase = read_at(aux+n+m);
        let shift = select(phase,vec2f(phase.x,-phase.y),i<j);
        let mask = read_at(aux+m).x;
        let delta = identity(p).x*inside + mask*(outside-inside);
        if (tm) {
            put(a+p, identity(p)+delta);
            put(b+p, delta);
            put(u+p, identity(p).x*(one-inv_in)-mask*(inv_out-inv_in));
        } else {
            put(h+p, params[4+4*i].y*identity(p)+delta);
            put(u+p, identity(p));
        }
        // Keep phases out of pivot scratch and reuse them on output.
        tree[dst+p] = shift;
    }
    sync();
    if (tm) {
        invert(a);
        invert(u);
        // I - D eps^-1 D = diag(beta²) + D eps^-1 (eps-I) D.
        // Keep the small diagonal term accurate at a Rayleigh cutoff.
        product(a,b,h,false,false);
        for (var p=lane; p<nn; p+=workgroup_size_x) {
            let v = params[4+4*(p/n)];
            let q = params[4+4*(p%n)].x;
            put(h+p, v.y*identity(p)+v.x*q*read_at(h+p));
            longitudinal[index*nn+p] = -q*mul(tree[dst+p],read_at(a+p));
        }
        sync();
    }
    let relative = scatter_operators(thickness,y,true);
    for (var p=lane; p<nn; p+=workgroup_size_x) {
        let shift = tree[dst+p];
        let reflect = mul(shift,read_at(a+p));
        let transmit = mul(shift,read_at(b+p))+select(zero,identity(p),relative);
        tree[dst+p] = reflect;
        tree[dst+nn+p] = reflect;
        tree[dst+2*nn+p] = transmit;
        tree[dst+3*nn+p] = transmit;
    }
    report();
}

// Populate the other leaves before any joins overwrite the scattering
// blocks. Longitudinal matrices stay read-only and can be shared directly.
@compute @workgroup_size(workgroup_size_x)
fn repeat_slices(@builtin(workgroup_id) group: vec3u, @builtin(num_workgroups) groups: vec3u,
                 @builtin(local_invocation_index) local: u32) {
    let index = group.x;
    if (index==0 || index==groups.x-1) { return; }
    let first = u32(params[4+4*n+4*index].y);
    if (first==index) { return; }
    let src = leaf(first,groups.x)*4*n*n;
    let dst = leaf(index,groups.x)*4*n*n;
    for (var p=local; p<4*n*n; p+=workgroup_size_x) { tree[dst+p] = tree[src+p]; }
    if (local==0u) { atomicAdd(&status[1],1u); }
}

// X,Y are the waves travelling down/up at the seam. Apply the outer
// transmissions to get the parent's scattering blocks. Reuse the two
// consumed blocks in each child for the downward sweep's X,Y maps.
fn emit(node: u32, from_top: bool, down: u32, up: u32) {
    let left = 8*node*nn;
    let right = left+4*nn;
    let dst = 4*node*nn;
    for (var p=lane; p<nn; p+=workgroup_size_x) {
        let row = (p/n)*n;
        var outgoing_down = zero;
        var outgoing_up = zero;
        for (var k=0u; k<n; k++) {
            let j = k*n+p%n;
            outgoing_down += mul(tree[right+2*nn+row+k],read_at(down+j));
            outgoing_up += mul(tree[left+3*nn+row+k],read_at(up+j));
        }
        if (from_top) {
            tree[dst+p] = tree[left+p]+outgoing_up;
            tree[dst+2*nn+p] = outgoing_down;
            tree[left+nn+p] = read_at(down+p);
            tree[left+2*nn+p] = read_at(up+p);
        } else {
            tree[dst+nn+p] = tree[right+nn+p]+outgoing_down;
            tree[dst+3*nn+p] = outgoing_up;
            tree[right+p] = read_at(down+p);
            tree[right+3*nn+p] = read_at(up+p);
        }
    }
    sync();
}

// One dispatch per tree level. With P = lower reflection of the left
// child and Q = upper reflection of the right, solve
// X = T_left d + P Y, Y = Q X + T'_right u for both incident directions.
@compute @workgroup_size(workgroup_size_x)
fn join(@builtin(workgroup_id) group: vec3u, @builtin(num_workgroups) groups: vec3u,
        @builtin(local_invocation_index) local: u32) {
    let node = groups.x+group.x;
    if (node >= arrayLength(&tree)/(8*n*n)) { return; }
    setup(local,group.x);
    let left = 8*node*nn;
    let right = left+4*nn;
    for (var p=lane; p<nn; p+=workgroup_size_x) {
        put(a+p, tree[left+nn+p]);
        put(b+p, tree[right+p]);
        put(u+p, tree[left+2*nn+p]);
        put(z+p, tree[right+3*nn+p]);
    }
    sync();
    product(a,b,h,false,true);
    invert(h);
    product(h,u,t,false,false);
    product(b,t,u,false,false);
    emit(node,true,t,u);
    product(a,z,t,false,false);
    product(h,t,a,false,false);
    product(b,a,t,false,false);
    for (var p=lane; p<nn; p+=workgroup_size_x) {
        put(t+p,read_at(t+p)+read_at(z+p));
    }
    sync();
    emit(node,false,a,t);
    report();
}

@compute @workgroup_size(workgroup_size_x)
fn descend(@builtin(workgroup_id) group: vec3u, @builtin(num_workgroups) groups: vec3u,
           @builtin(local_invocation_index) local: u32) {
    let node = groups.x+group.x;
    if (node >= arrayLength(&tree)/(8*n*n)) { return; }
    let left = 8*node*n*n;
    let right = left+4*n*n;
    let src = 2*node*n;
    for (var i=local; i<n; i+=workgroup_size_x) {
        var x = zero;
        var y = zero;
        for (var j=0u; j<n; j++) {
            let p = i*n+j;
            let d = incoming[src+j];
            let v = incoming[src+n+j];
            x += mul(tree[left+n*n+p],d)+mul(tree[right+p],v);
            y += mul(tree[left+2*n*n+p],d)+mul(tree[right+3*n*n+p],v);
        }
        incoming[2*src+i] = incoming[src+i];
        incoming[2*src+n+i] = y;
        incoming[2*src+2*n+i] = x;
        incoming[2*src+3*n+i] = incoming[src+n+i];
    }
}

// Each leaf still holds one complete outgoing scattering equation after
// the upward sweep. Compare it with the wave entering the adjacent leaf.
// This checks the solve itself, independently of Fourier truncation.
@compute @workgroup_size(workgroup_size_x)
fn check_faces(@builtin(workgroup_id) group: vec3u, @builtin(num_workgroups) groups: vec3u,
               @builtin(local_invocation_index) local: u32) {
    let index = group.x;
    let count = groups.x;
    let id = leaf(index,count);
    let src = 2*n*id;
    let top = (id%2u)==0u;
    let outside = index==0 || index==count-1;
    let next = select(index+1,index-1,top != outside);
    for (var i=local; i<n; i+=workgroup_size_x) {
        var expected = zero;
        var actual = zero;
        if (outside) {
            let y = params[0].x;
            let q = 4u+4u*i;
            let load = select(params[q+3],params[q+1],index==0);
            let reflection = divide(y*one-load,y*one+load);
            expected = mul(reflection,incoming[src+select(0u,n,index==0)+i]);
            if (index==0 && i==n/2) { expected += divide(2.0*load,y*one+load); }
            actual = incoming[2*n*leaf(next,count)+select(n,0u,index==0)+i];
        } else {
            let first = (4*id+select(2u,0u,top))*n*n+i*n;
            let second = (4*id+select(1u,3u,top))*n*n+i*n;
            for (var j=0u; j<n; j++) {
                expected += mul(tree[first+j],incoming[src+j])+mul(tree[second+j],incoming[src+n+j]);
            }
            actual = incoming[2*n*leaf(next,count)+select(0u,n,top)+i];
        }
        if (length(expected-actual)>0.001*(1.0+length(actual)+length(expected))) {
            atomicOr(&status[0],2u);
        }
    }
    if (local==0) { atomicAdd(&status[1],1u); }
}

fn wave(q: vec2f, distance: f32) -> vec2f {
    let angle = q.x*distance;
    return exp(-q.y*distance)*vec2f(cos(angle),sin(angle));
}

// Sample planes are seams, so both incident amplitudes are available.
// Above and below the stack, propagate the exterior waves away from it.
fn field_at(index: u32, i: u32, count: u32, distance: f32) -> vec4f {
    let face = clamp(index,1u,count-1);
    let d = incoming[2*n*leaf(face,count)+i];
    let v = incoming[2*n*leaf(face-1,count)+n+i];
    let q = 4+4*i;
    var f = d+v;
    var g = params[0].x*(d-v);
    if (index==0u) {
        let beta = params[q+1];
        let inc = select(zero,one,i==n/2);
        let reflected = mul(f-inc,wave(beta,-distance));
        let source = mul(inc,wave(vec2f(beta.x,0),distance));
        f = source+reflected;
        g = mul(beta,source-reflected);
    } else if (index==count-1) {
        f = mul(f,wave(params[q+2],distance));
        g = mul(params[q+3],f);
    }
    return vec4f(f,g);
}

@compute @workgroup_size(workgroup_size_x)
fn sample_rows(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
    let row = group.x;
    let info = rows[row];
    let index = u32(info.x);
    let count = arrayLength(&incoming)/(4*n);
    let kind = u32(params[2].x);
    let components = u32(params[2].y);
    let dst = 2+row*(2+n*components);
    if (local==0u) {
        if (row==0u) {
            coeff[0] = vec2f(f32(n),f32(kind));
            coeff[1] = vec2f(f32(components),0);
        }
        coeff[dst] = info.zw;
        var loss = zero;
        if (index==count-1) {
            loss = vec2f(params[1].y);
        } else if (index>0u) {
            let base = 4+4*n+4*index;
            loss = vec2f(params[base+2].y,params[base+3].y);
        }
        coeff[dst+1] = params[3].y*loss;
    }
    for (var i=local; i<n; i+=workgroup_size_x) {
        let pair = field_at(index,i,count,info.y);
        let f = pair.xy;
        let g = pair.zw;
        if (kind==4u) {
            coeff[dst+2+i] = f;
            coeff[dst+2+n+i] = g;
        } else if (components==2u) {
            var ez = -params[4+4*i].x*f;
            if (index==count-1) {
                ez = divide(ez,one+params[1]);
            } else if (index>0u) {
                ez = zero;
                let first = u32(params[4+4*n+4*index].y);
                for (var j=0u; j<n; j++) {
                    let fj = field_at(index,j,count,info.y).xy;
                    ez += mul(longitudinal[first*n*n+i*n+j],fj);
                }
            }
            coeff[dst+2+i] = g;
            coeff[dst+2+n+i] = ez;
        } else {
            coeff[dst+2+i] = f;
        }
    }
}

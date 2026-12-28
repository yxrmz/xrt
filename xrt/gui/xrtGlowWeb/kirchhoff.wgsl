// Scalar Kirchhoff integral on two physical surfaces. One workgroup per
// receiver. On each uniform three-point panel interpolate phase and complex
// envelope separately, integrating the quadratic chirp analytically (Filon).
fn mul(a:vec2f,b:vec2f)->vec2f {return vec2f(a.x*b.x-a.y*b.y,a.x*b.y+a.y*b.x);}
fn minusI(a:vec2f)->vec2f {return vec2f(a.y,-a.x);}
fn cis(x:f32)->vec2f {return vec2f(cos(x),sin(x));}

// Chebyshev fits converted to powers: F(t)/t on [0,4], then
// t exp(-it²/2) (F(infinity)-F(t)), F(t)=integral_0^t exp(ix²/2) dx.
fn near_zero(u:f32)->vec2f {
    var v=vec2f(0);
    v=v*u+vec2f(-7.20283056e-9,-5.80450872e-9);
    v=v*u+vec2f(-2.93103755e-8,3.74326723e-8);
    v=v*u+vec2f(2.22948185e-7,1.71651737e-7);
    v=v*u+vec2f(7.99813881e-7,-1.06435368e-6);
    v=v*u+vec2f(-4.89945068e-6,-3.59254924e-6);
    v=v*u+vec2f(-1.49697529e-5,2.10036056e-5);
    v=v*u+vec2f(8.49013095e-5,5.86058888e-5);
    v=v*u+vec2f(2.14018022e-4,-3.21663804e-4);
    v=v*u+vec2f(-1.13835392e-3,-7.25745333e-4);
    v=v*u+vec2f(-2.26961995e-3,3.74348183e-3);
    v=v*u+vec2f(1.13718209e-2,6.49183128e-3);
    v=v*u+vec2f(1.68040317e-2,-3.16856743e-2);
    v=v*u+vec2f(-8.02884038e-2,-3.88095409e-2);
    v=v*u+vec2f(-7.83729521e-2,1.83054212e-1);
    v=v*u+vec2f(3.70440559e-1,1.34046641e-1);
    v=v*u+vec2f(1.82978296e-1,-6.53301690e-1);
    v=v*u+vec2f(-9.77997953e-1,-1.71060339e-1);
    v=v*u+vec2f(-3.55109033e-2,1.19152590e+0);
    v=v*u+vec2f(1.08844288e+0,-2.18947093e-1);
    v=v*u+vec2f(-4.42187176e-1,-5.79595370e-1);
    v=v*u+vec2f(2.30730731e-1,4.02388245e-1);
    return v;
}
fn tail(u:f32)->vec2f {
    var v=vec2f(0);
    v=v*u+vec2f(1.45245214e-10,-3.15197366e-10);
    v=v*u+vec2f(2.46852973e-10,6.66218765e-10);
    v=v*u+vec2f(-1.97428665e-9,6.51705878e-10);
    v=v*u+vec2f(2.15975177e-9,-3.84468617e-9);
    v=v*u+vec2f(3.40009668e-9,7.45859534e-9);
    v=v*u+vec2f(-1.83740797e-8,-7.88023236e-9);
    v=v*u+vec2f(4.68795187e-8,-1.68192320e-8);
    v=v*u+vec2f(-5.31385879e-8,1.25366569e-7);
    v=v*u+vec2f(-1.75288526e-7,-3.54809613e-7);
    v=v*u+vec2f(1.20717773e-6,2.55661084e-7);
    v=v*u+vec2f(-3.10650887e-6,2.83850687e-6);
    v=v*u+vec2f(-2.73389927e-6,-1.58134909e-5);
    v=v*u+vec2f(6.67468356e-5,2.33928062e-5);
    v=v*u+vec2f(-2.65132384e-4,2.70907963e-4);
    v=v*u+vec2f(-1.15126170e-3,-2.43863644e-3);
    v=v*u+vec2f(2.99961719e-2,-5.50603139e-3);
    v=v*u+vec2f(3.08171919e-2,9.97162202e-1);
    return v;
}

struct End {offset:f32, e:vec2f, f:vec2f}
fn endpoint(t:f32)->End {
    let e=cis(.5*t*t);
    if abs(t)<=4. {return End(0.,e,t*near_zero(t*t*.125-1.));}
    // Keep the common asymptote separate to retain small FP32 tails.
    return End(sign(t)*.88622692545,e,-mul(e,tail(32./(t*t)-1.))/t);
}

// Two terms of the endpoint expansion away from a stationary point.
// Completing the square here would subtract two very large phases.
fn edge(a:vec2f,derivative:vec2f,phase:f32,slope:f32,q:f32)->vec2f {
    let inv=1./slope;
    return mul(cis(phase),inv*(minusI(a)+inv*(derivative-a*(2.*q*inv))));
}

fn chirp(a:vec3f,b:vec3f,d:vec3f)->vec2f {
    let l=.5*(d.z-a.z);
    let q=.5*(a.z+d.z)-b.z;
    let even=.5*(a.xy+d.xy);
    let odd=.5*(d.xy-a.xy);
    if abs(q)<.002 {
        var m:vec3f;
        if abs(l)<.2 {
            let v=l*l;
            m=vec3f(2.+v*(-1./3.+v*(1./60.-v/2520.)),
                l*(2./3.+v*(-1./15.+v*(1./420.-v/22680.))),
                2./3.+v*(-1./5.+v*(1./84.-v/3240.)));
        } else {
            let m0=2.*sin(l)/l;
            let m1=(m0-2.*cos(l))/l;
            m=vec3f(m0,m1,m0-2.*m1/l);
        }
        return mul(cis(b.z),b.xy*(m.x-m.z)+mul(cis(q),even*m.z-minusI(odd)*m.y));
    }
    if abs(l)-2.*abs(q)>max(32.,10.*sqrt(abs(q))) {
        let second=2.*(even-b.xy);
        return edge(d.xy,odd+second,d.z,l+2.*q,q)-edge(a.xy,odd-second,a.z,l-2.*q,q);
    }
    let h=sqrt(2.*abs(q));
    let t=sign(q)*l/h;
    let flip=vec2f(1,sign(q));
    let left=endpoint(t-h);
    let right=endpoint(t+h);
    // Zeroth, first and second moments about panel center.
    let zero=right.f-left.f+vec2f(right.offset-left.offset);
    let one=minusI(right.e-left.e);
    let two=minusI((t+h)*right.e-(t-h)*left.e-zero);
    let linear=(one-t*zero)/h;
    let square=(two-2.*t*one+t*t*zero)/(h*h);
    let integral=mul(b.xy,zero*flip)+mul(odd,linear*flip)+mul(even-b.xy,square*flip);
    return mul(cis(b.z-.5*sign(q)*t*t),integral)/h;
}

struct Point {pos:vec4f, normal:vec4f, field:vec2f}
struct Receiver {r:vec4f}
@group(0) @binding(0) var<storage,read> points:array<Point>;
@group(0) @binding(1) var<storage,read> receivers:array<Receiver>;
@group(0) @binding(2) var<storage,read_write> result:array<vec2f>;
@group(0) @binding(3) var<uniform> params:vec4f; // nx, ny, wavenumber, batch offset

fn value(i:u32,r:Receiver)->vec3f {
    let p=points[i];
    let v=r.r.xyz-p.pos.xyz;
    let D=length(v);
    let weight=(p.normal.w+dot(p.normal.xyz,v)/D)/D;
    // Exact D - longitudinal displacement. Rationalize only for
    // forward flights to avoid a near-zero denominator on tilted grids.
    var excess=D-v.y;
    if v.y>0. {excess=dot(v.xz,v.xz)/(D+v.y);}
    let phase=params.z*((p.pos.w-r.r.w)+excess);
    return vec3f(p.field*weight,phase);
}

var<workgroup> rows:array<vec3f,385>;
var<workgroup> partial:array<vec2f,64>;
@compute @workgroup_size(64)
fn surface(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) tid:u32) {
    let nx=u32(params.x);
    let ny=u32(params.y);
    let index=u32(params.w)+group.x;
    let r=receivers[index];
    for(var j=tid;j<ny;j+=64u) {
        let start=j*nx;
        var a=value(start,r);
        var phase=value(start+nx/2u,r).z;
        let last=value(start+nx-1u,r).z;
        let l=.5*(last-a.z);
        let q=.5*(last+a.z)-phase;
        // Follow the stationary point continuously out to the nearer
        // endpoint. Switching straight to the midpoint gives a phase jump.
        if abs(q)>1. {
            let x=clamp(-l/(2.*q),-1.,1.);
            phase+=x*(l+q*x);
            // On a short, wide gap even a flat crystal has nonquadratic
            // phase. The whole-row fit can miss by several grid intervals.
            // Recenter the local fit before using its phase in the next
            // integration direction, where jumps between rows alias.
            var mid=u32(clamp(round(f32(nx/2u)*(x+1.)),1.,f32(nx-2u)));
            for(var iter=0;iter<3;iter++) {
                let p1=value(start+mid-1u,r).z;
                let p2=value(start+mid,r).z;
                let p3=value(start+mid+1u,r).z;
                let u=.5*(p3-p1);
                let v=.5*(p3+p1)-p2;
                if abs(v)<=.01 {break;}
                let z=clamp(-u/(2.*v),-f32(mid),f32(nx-1u-mid));
                phase=p2+z*(u+z*v);
                let next=u32(clamp(round(f32(mid)+z),1.,f32(nx-2u)));
                if next==mid {break;}
                mid=next;
            }
        }
        let shift=vec3f(0,0,phase);
        var sum=vec2f(0);
        a-=shift;
        for(var i=1u;i<nx;i+=2u) {
            let b=value(start+i,r)-shift;
            let d=value(start+i+1u,r)-shift;
            sum+=chirp(a,b,d);
            a=d;
        }
        rows[j]=vec3f(sum,phase);
    }
    workgroupBarrier();
    var acc=vec2f(0);
    for(var j=2u*tid;j<ny-1u;j+=128u) {
        acc+=chirp(rows[j],rows[j+1u],rows[j+2u]);
    }
    partial[tid]=acc;
    for(var step=32u;step>0u;step/=2u) {
        workgroupBarrier();
        if tid<step {partial[tid]+=partial[tid+step];}
    }
    if tid==0u {result[index]=partial[0];}
}

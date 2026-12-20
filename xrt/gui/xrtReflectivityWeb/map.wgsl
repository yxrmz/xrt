// Result comes from the same fresnel.wgsl as the compute pipeline.
// Render one pixel per grid cell. The lowest angle is at the bottom.
struct View {
    width: u32,
    height: u32,
    polarization: u32,
    phase: u32,
    decades: f32,
    imaginary_sign: f32,
    colors: array<vec4f, 256>,
    crop: vec4u, // first column and row, visible columns and rows
    x_axis: vec4f,
    y_axis: vec4f,
    depth: vec4f,
}

@group(0) @binding(0) var<storage, read> fields: array<Result>;
@group(0) @binding(1) var<uniform> view: View;

@vertex
fn screen(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    let x = select(-1.0, 3.0, i == 1u);
    let y = select(-1.0, 3.0, i == 2u);
    return vec4f(x, y, 0, 1);
}

fn scaled(field: Result) -> f32 {
    let z = select(field.s, field.p, view.polarization == 1u);
    var value = dot(z, z);
    if (view.phase != 0u) {
        if (value > 0.0) {
            value = 0.5 + atan2(view.imaginary_sign * z.y, z.x) / 6.28318530718;
        } else {
            value = 0.5;
        }
    } else {
        if (view.polarization == 2u) {
            value = 0.5 * (dot(field.s, field.s) + dot(field.p, field.p));
        }
        if (view.decades > 0.0) {
            value = 1.0 + log2(max(value, 1e-30)) / (log2(10.0) * view.decades);
        }
    }
    return clamp(value, 0.0, 1.0);
}

@fragment
fn heatmap(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
    let row = view.height - 1u - u32(pixel.y);
    let field = fields[row * view.width + u32(pixel.x)];
    if (field.status != 0u) {
        return vec4f(1, 0, 1, 1);
    }
    return view.colors[u32(round(255.0 * scaled(field)))];
}

struct Vertex {
    @builtin(position) position: vec4f,
    @location(0) point: vec3f,
    @location(1) error: f32,
}

// One strip per pair of adjacent angle rows. Derive every vertex from
// the resident fields, including when the camera or display scale changes.
@vertex
fn surface(@builtin(vertex_index) i: u32, @builtin(instance_index) row: u32) -> Vertex {
    let cell = vec2u(i / 2u, row + i % 2u);
    let xy = view.crop.xy + cell;
    let field = fields[xy.y * view.width + xy.x];
    let uv = vec2f(cell) / vec2f(view.crop.zw - vec2u(1));
    let point = vec4f(uv, scaled(field), 1);
    let pos = vec4f(dot(view.x_axis, point), dot(view.y_axis, point),
                    dot(view.depth, point), 1);
    return Vertex(pos, point.xyz, select(0.0, 1.0, field.status != 0u));
}

@fragment
fn shade(vertex: Vertex) -> @location(0) vec4f {
    let point = vertex.point;
    let normal = normalize(cross(dpdx(point), dpdy(point)));
    let light = 0.65 + 0.35 * abs(dot(normal, vec3f(-0.4, 0.3, 0.8660254)));
    if (vertex.error > 0.0) { return vec4f(1, 0, 1, 1); }
    // Only join samples that are on the same side of a wrapped phase
    // discontinuity. Do not interpolate a ramp from +180 to -180 degrees.
    if (view.phase != 0u) {
        let size = view.crop.zw - vec2u(1);
        let grid = point.xy * vec2f(size);
        let cell = min(vec2u(grid), size - vec2u(1));
        let xy = cell + view.crop.xy;
        let start = xy.y * view.width + xy.x;
        let side = grid - vec2f(cell);
        let corner = select(start, start + view.width + 1u, side.x + side.y > 1.0);
        let a = scaled(fields[corner]);
        let b = scaled(fields[start + 1u]);
        let c = scaled(fields[start + view.width]);
        if (max(a, max(b, c)) - min(a, min(b, c)) > 0.5) { discard; }
    }
    let index = u32(round(255.0 * clamp(point.z, 0.0, 1.0)));
    return vec4f(view.colors[index].rgb * light, 1);
}

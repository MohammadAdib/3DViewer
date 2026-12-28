//! Renders a model to PNG the same way Explorer would get it.
//! cargo run --release --example render -- <model> <out.png> [size]

use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("usage: render <model> <out.png> [size]");
        std::process::exit(2);
    }
    let size: u32 = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(256);
    let data = std::fs::read(&args[1]).expect("read model");
    let t = Instant::now();
    let mesh = match viewer3d_thumbs::load(&data, Some(&args[1])) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("load failed: {e}");
            std::process::exit(1);
        }
    };
    let t_load = t.elapsed();
    let Some(img) = viewer3d_thumbs::render::render(&mesh, size) else {
        eprintln!("nothing to draw");
        std::process::exit(1);
    };
    println!(
        "{}: {} triangles, load {:?}, render {:?}",
        args[1],
        mesh.triangles(),
        t_load,
        t.elapsed() - t_load
    );
    let rgba: Vec<u8> = img.bgra.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0], p[3]]).collect();
    let f = std::fs::File::create(&args[2]).expect("create png");
    let mut enc = png::Encoder::new(std::io::BufWriter::new(f), img.w, img.h);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.write_header().unwrap().write_image_data(&rgba).unwrap();
}

use aier_core::model_builder::{ModelBuilder, Settings};
use std::{env, fs, path::Path, time::Instant};

fn main() -> Result<(), String> {
    let args: Vec<_> = env::args().skip(1).collect();
    if args.len() < 2 {
        return Err("print_model scan.{ply,stl,obj} output.stl [settings-json-file]".into());
    }
    let start = Instant::now();
    let mut builder = ModelBuilder::load(
        &fs::read(&args[0]).map_err(|e| e.to_string())?,
        &Path::new(&args[0])
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase(),
    )?;
    println!("load {:?} {}", start.elapsed(), builder.details());
    let cfg: Settings = if args.len() > 2 {
        serde_json::from_slice(&fs::read(&args[2]).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?
    } else {
        Settings::default()
    };
    println!("{} {:?}", builder.build(&cfg)?, start.elapsed());
    fs::write(
        &args[1],
        dentcraft_io::write_stl_binary(builder.mesh().unwrap()),
    )
    .map_err(|e| e.to_string())
}

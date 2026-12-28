// Minimal `gcc` stand-in for windres preprocessing (resource files have no #include).
use std::env;
use std::fs;
use std::io::{Read, Write};
use std::process;

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if let Ok(logp) = env::var("GCC_SHIM_LOG") {
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(logp) {
            let _ = writeln!(f, "ARGS: {:?}", args);
        }
    }
    if args.iter().any(|a| a == "--version" || a == "-v") {
        println!("gcc (shim for windres preprocessing) 14.2.0");
        return;
    }
    let mut output: Option<String> = None;
    let mut input: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if a == "-o" {
            if i + 1 < args.len() { output = Some(args[i + 1].clone()); i += 2; continue; }
        } else if a.starts_with("-o") && a.len() > 2 {
            output = Some(a[2..].to_string());
        } else if !a.starts_with('-') {
            input = Some(a.clone());
        }
        i += 1;
    }
    let mut text = String::new();
    match &input {
        Some(inp) => { text = fs::read_to_string(inp).unwrap_or_default(); }
        None => { let _ = std::io::stdin().read_to_string(&mut text); }
    }
    let mut out = String::new();
    for line in text.lines() {
        let t = line.trim_start();
        if t.starts_with('#') { continue; }
        out.push_str(line);
        out.push('\n');
    }
    match output {
        Some(o) => { if let Err(e) = fs::write(&o, out) { eprintln!("gcc shim: {}", e); process::exit(1); } }
        None => { let _ = std::io::stdout().write_all(out.as_bytes()); }
    }
}

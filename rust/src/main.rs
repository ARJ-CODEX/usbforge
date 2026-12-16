use sha2::{Digest, Sha256};
use std::io::Read;
fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 3 || args[1] != "sha256" {
        eprintln!("usage: usbforge-hash sha256 <file>");
        std::process::exit(2);
    }
    let mut f = match std::fs::File::open(&args[2]) {
        Ok(f) => f,
        Err(e) => { eprintln!("open failed: {e}"); std::process::exit(1); }
    };
    let total = f.metadata().map(|m| m.len()).unwrap_or(0);
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1024 * 1024];
    let mut done: u64 = 0;
    let mut last_report: u64 = 0;
    loop {
        match f.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                hasher.update(&buf[..n]);
                done += n as u64;
                if done - last_report >= 64 * 1024 * 1024 {
                    last_report = done;
                    eprintln!("PROGRESS {done} {total}");
                }
            }
            Err(e) => { eprintln!("read failed: {e}"); std::process::exit(1); }
        }
    }
    eprintln!("PROGRESS {done} {total}");
    let digest = hasher.finalize();
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    println!("{hex} {done}");
}

// Resolve the shared samples independently of the directory used to run Cargo.
pub const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures");

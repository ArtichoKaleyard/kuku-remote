//! Official First-Party `kuku` CLI (`kuku remote ...` & `kuku mcp ...`).

mod cli_core;

fn main() {
    kuku_proto::register_native_build_version(env!("KUKU_NATIVE_BUILD_VERSION"));
    kuku_proto::register_native_release_key(env!("KUKU_DERIVED_RELEASE_KEY"));
    std::process::exit(cli_core::run_from_env());
}

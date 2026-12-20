fn main() {
    println!("cargo:rerun-if-changed=assets/clay.ico");
    winresource::WindowsResource::new()
        .set_icon("assets/clay.ico")
        .set("FileDescription", "Clay")
        .set("ProductName", "Clay")
        .compile()
        .expect("Could not embed Clay's window icon");
}

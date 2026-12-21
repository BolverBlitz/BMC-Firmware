//! Compile the production HAL with its locked dependencies and a test driver.
#![allow(dead_code)]
mod helpers;
mod power_controller;

#[derive(Debug)]
struct NodeId(u8);
impl NodeId {
    fn to_bitfield(&self) -> u8 {
        1 << self.0
    }
}

extern "C" {
    fn start_case();
    fn observed() -> u32;
    fn drop_enable();
}

fn main() {
    use power_controller::PowerController;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let dir = std::path::Path::new("/sys/bus/platform/devices");
    assert!(dir.join("tp2-fixture").is_file());
    let paths = [1, 2, 3, 4].map(|i| dir.join(format!("node{i}-power/state")));
    for path in &paths {
        std::fs::create_dir(path.parent().unwrap()).unwrap();
    }
    for mask in (0u8..16).rev() {
        for (i, path) in paths.iter().enumerate() {
            let state = if mask & (1 << i) != 0 {
                "enabled"
            } else {
                "disabled"
            };
            std::fs::write(path, state).unwrap();
        }
        unsafe { start_case() };
        let controller = PowerController::new(false).unwrap();
        let request = unsafe { observed() };
        if mask == 15 {
            println!(
                "Supplies {mask:04b}, requested {:04b}, explicit {:04b}, output high {:04b}",
                request >> 8,
                (request >> 4) & 15,
                request & 15
            );
        }
        assert_eq!(
            request,
            0xff0 | mask as u32,
            "supply mask {mask:04b}, GPIO request {request:03x}"
        );
        assert_eq!(
            runtime.block_on(controller.read_power_mask()).unwrap(),
            mask
        );
        // Recreate the incident: regulators remain enabled while EN goes low.
        unsafe { drop_enable() };
        assert_eq!(runtime.block_on(controller.read_power_mask()).unwrap(), 0);
    }
    for invalid in [Some("unknown"), None] {
        match invalid {
            Some(value) => std::fs::write(&paths[3], value).unwrap(),
            None => std::fs::remove_file(&paths[3]).unwrap(),
        }
        unsafe { start_case() };
        assert!(PowerController::new(false).is_err());
        assert_eq!(
            unsafe { observed() },
            0,
            "partial GPIO request on read failure"
        );
    }
    println!("GPIO v2: all 16 supply masks preserved on first request and readback, both invalid states rejected before any request");
}

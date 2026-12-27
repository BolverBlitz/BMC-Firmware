//! Compile the production HAL with its locked dependencies and a test driver.
#![allow(dead_code)]
mod helpers;
mod power_controller;

#[derive(Debug, Clone, Copy)]
enum NodeId {
    Node1,
    Node2,
    Node3,
    Node4,
}
impl NodeId {
    fn to_bitfield(&self) -> u8 {
        1 << *self as u8
    }
}

extern "C" {
    fn start_case();
    fn observed() -> u32;
    fn drop_enable();
}

fn main() {
    use power_controller::PowerController;
    use NodeId::*;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let dir = std::path::Path::new("/sys/bus/platform/devices");
    assert!(dir.join("tp2-fixture").is_file());
    let readback = |controller: &PowerController| {
        [Node1, Node2, Node3, Node4]
            .into_iter()
            .fold(0, |mask, node| {
                let on = runtime.block_on(controller.read_node_power(node)).unwrap();
                mask | if on { node.to_bitfield() } else { 0 }
            })
    };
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
        let controller = PowerController::new(true).unwrap();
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
        assert_eq!(controller.startup_mask(), (mask != 0).then_some(mask));
        assert_eq!(readback(&controller), mask);
        // Recreate the incident: regulators remain enabled while EN goes low.
        unsafe { drop_enable() };
        assert_eq!(readback(&controller), 0);
    }
    for invalid in [Some("unknown"), None] {
        match invalid {
            Some(value) => std::fs::write(&paths[3], value).unwrap(),
            None => std::fs::remove_file(&paths[3]).unwrap(),
        }
        unsafe { start_case() };
        assert!(PowerController::new(true).is_err());
        assert_eq!(
            unsafe { observed() },
            0,
            "partial GPIO request on read failure"
        );
    }
    // On v2.5.2 all four regulator consumers can start out disabled on a
    // warm boot. Only the latch knows which nodes were already running.
    for path in &paths {
        std::fs::write(path, "disabled\n").unwrap();
    }
    // Older kernels only expose the two words via a read-only mapping.
    // gpio.sh redirects that mapping to this private sparse tmpfs file.
    unsafe { start_case() };
    assert!(PowerController::new(false).is_err());
    assert_eq!(unsafe { observed() }, 0);
    {
        use std::os::unix::fs::FileExt;
        let sram = std::fs::File::create(dir.join("tp2-sram-fixture")).unwrap();
        sram.set_len(0x0709_1000).unwrap();
        sram.write_all_at(b"TPi2", 0x0709_0108).unwrap();
        sram.write_all_at(&0x9fu32.to_le_bytes(), 0x0709_010c).unwrap();
        let controller = PowerController::new(false).unwrap();
        assert_eq!(unsafe { observed() }, 0xffd);
        assert_eq!(controller.startup_mask(), Some(13));
        assert_eq!(readback(&controller), 13);
    }
    let latch = dir.join("gpio-latch");
    std::fs::create_dir(&latch).unwrap();
    let valid = latch.join("shadow_valid");
    let shadow = latch.join("shadow");
    std::fs::write(&valid, "1\n").unwrap();
    for mask in 0u8..16 {
        let enables = (!mask).reverse_bits() as u32 & 0xf0;
        std::fs::write(&shadow, format!("0x{:08x}\n", 0x1f | (enables << 1))).unwrap();
        unsafe { start_case() };
        let controller = PowerController::new(false).unwrap();
        assert_eq!(unsafe { observed() }, 0xff0 | mask as u32);
        assert_eq!(controller.startup_mask(), Some(mask));
        assert_eq!(readback(&controller), mask);
        std::fs::write(&shadow, "0x1ff").unwrap();
        assert_eq!(readback(&controller), 0);
        assert_eq!(controller.startup_mask(), Some(mask));
    }
    std::fs::write(&shadow, "0x0").unwrap();
    unsafe { start_case() };
    let cold = PowerController::new(false).unwrap();
    assert_eq!(cold.startup_mask(), None);
    assert_eq!(unsafe { observed() }, 0xff0);
    drop(cold);
    for (cookie, word) in [("0", "0x1f"), ("1", "unknown")] {
        std::fs::write(&valid, cookie).unwrap();
        std::fs::write(&shadow, word).unwrap();
        unsafe { start_case() };
        assert!(PowerController::new(false).is_err());
        assert_eq!(unsafe { observed() }, 0);
    }
    println!("GPIO v2: all 16 legacy and latch masks preserved, cold start and invalid snapshots checked");
}

// Copyright 2023 Turing Machines
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
use super::{
    helpers::{bit_iterator, load_lines, parse_node_power_state},
    NodeId,
};
use anyhow::Context;
use gpiod::{Chip, Lines, Options, Output};
use std::path::PathBuf;
use std::{str::FromStr, time::Duration};
use tokio::time::sleep;
use tracing::{debug, trace};

const SYS_LED: &str = "/sys/class/leds/fp::power/brightness";
const SYS_LED_2_0_5: &str = "/sys/class/leds/fp:sys/brightness";
const STATUS_LED: &str = "/sys/class/leds/fp::status/brightness";
const STATUS_LED_2_0_5: &str = "/sys/class/leds/fp:reset/brightness";
const PORT1_EN: &str = "node1-en";
const PORT2_EN: &str = "node2-en";
const PORT3_EN: &str = "node3-en";
const PORT4_EN: &str = "node4-en";

// This structure is a thin layer that abstracts away the interaction details
// with Linux's power subsystem.
pub struct PowerController {
    enable: [Lines<Output>; 4],
    sysfs_power: PathBuf,
    sysfs_reset: PathBuf,
}

impl PowerController {
    pub fn new(is_latching_system: bool) -> anyhow::Result<Self> {
        let chip1 = if is_latching_system {
            "/dev/gpiochip1"
        } else {
            "/dev/gpiochip2"
        };

        let chip1 = Chip::new(chip1).context(chip1)?;
        let lines = load_lines(&chip1);
        let port1 = *lines
            .get(PORT1_EN)
            .ok_or(anyhow::anyhow!("cannot find PORT1_EN"))?;
        let port2 = *lines
            .get(PORT2_EN)
            .ok_or(anyhow::anyhow!("cannot find PORT2_EN"))?;
        let port3 = *lines
            .get(PORT3_EN)
            .ok_or(anyhow::anyhow!("cannot find PORT3_EN"))?;
        let port4 = *lines
            .get(PORT4_EN)
            .ok_or(anyhow::anyhow!("cannot find PORT4_EN"))?;

        // Requesting GPIOD outputs without OUTPUT_VALUES drives each line low.
        // On an RK1 that is a shutdown request even while the slot supply stays
        // enabled. Snapshot all four supplies *before* touching any enable line.
        let initial = initial_levels(|id| {
            std::fs::read_to_string(format!("/sys/bus/platform/devices/node{id}-power/state"))
        })?;
        let request = |pin, index: usize| {
            chip1
                .request_lines(
                    Options::output([pin])
                        .values([initial[index]])
                        .consumer("bmcd-enable"),
                )
                .with_context(|| format!("requesting node{}-en", index + 1))
        };
        let enable = [
            request(port1, 0)?,
            request(port2, 1)?,
            request(port3, 2)?,
            request(port4, 3)?,
        ];

        let sysfs_power = fallback_if_not_exist(SYS_LED, SYS_LED_2_0_5);
        let sysfs_reset = fallback_if_not_exist(STATUS_LED, STATUS_LED_2_0_5);

        Ok(PowerController {
            enable,
            sysfs_power,
            sysfs_reset,
        })
    }

    /// Function to power on/off given nodes. Powering of the nodes is controlled by
    /// the Linux subsystem.
    ///
    /// # Arguments
    ///
    /// * `node_states` bit-field representing the nodes on the turing-pi board,
    ///   where bit 1 is on and 0 equals off.
    /// * `node_mask`       bit-field to describe which nodes to control.
    ///
    /// # Returns
    ///
    /// * `Ok(())` when routine was executed successfully.
    /// * `Err(io error)` in the case there was a failure to write to the Linux
    ///   subsystem that handles the node powering.
    pub async fn set_power_node(&self, node_states: u8, node_mask: u8) -> anyhow::Result<()> {
        let updates = bit_iterator(node_states, node_mask);

        for (idx, state) in updates {
            trace!("setting power of node {}. state:{}", idx + 1, state);
            set_mode(idx + 1, state).await?;
            sleep(Duration::from_millis(100)).await;
            self.enable[idx].set_values(state)?;
        }

        Ok(())
    }

    /// Reset a given node by setting the reset pin logically high for 1 second
    pub async fn reset_node(&self, node: NodeId) -> anyhow::Result<()> {
        debug!("reset node {:?}", node);
        let bits = node.to_bitfield();

        self.set_power_node(0u8, bits).await?;
        sleep(Duration::from_secs(1)).await;
        self.set_power_node(bits, bits).await?;
        Ok(())
    }

    pub async fn power_led(&self, on: bool) -> anyhow::Result<()> {
        tokio::fs::write(&self.sysfs_power, if on { "1" } else { "0" })
            .await
            .context(SYS_LED)
    }

    pub async fn status_led(&self, on: bool) -> anyhow::Result<()> {
        tokio::fs::write(&self.sysfs_reset, if on { "1" } else { "0" })
            .await
            .context(STATUS_LED)
    }

    /// Only the supply state may determine whether cold-boot restore is needed.
    pub async fn read_supply_mask(&self) -> anyhow::Result<u8> {
        read_sysfs_power_mask().await
    }

    /// Report a node as enabled only when both the supply and EN are high.
    pub async fn read_power_mask(&self) -> anyhow::Result<u8> {
        let mut mask = self.read_supply_mask().await?;
        for (i, line) in self.enable.iter().enumerate() {
            if line.get_values(0u8)? & 1 == 0 {
                mask &= !(1 << i);
            }
        }
        Ok(mask)
    }
}

fn initial_levels(
    mut read: impl FnMut(usize) -> std::io::Result<String>,
) -> anyhow::Result<[bool; 4]> {
    let mut levels = [false; 4];
    for (i, level) in levels.iter_mut().enumerate() {
        let id = i + 1;
        let state = read(id).with_context(|| format!("cannot read supply for node {id}"))?;
        *level = parse_node_power_state(&state)
            .with_context(|| format!("unknown supply state for node {id}"))?;
    }
    Ok(levels)
}

pub async fn read_sysfs_power_mask() -> anyhow::Result<u8> {
    let mut mask = 0u8;
    for node_id in 1..=4 {
        let sys_path = format!("/sys/bus/platform/devices/node{}-power/state", node_id);
        let value = tokio::fs::read_to_string(&sys_path)
            .await
            .with_context(|| sys_path.clone())?;
        if parse_node_power_state(&value)
            .with_context(|| format!("unknown supply state for node {node_id}"))?
        {
            mask |= 1 << (node_id - 1);
        }
    }
    Ok(mask)
}

async fn set_mode(node_id: usize, node_state: u8) -> std::io::Result<()> {
    let node_value = if node_state > 0 {
        "enabled"
    } else {
        "disabled"
    };

    let sys_path = format!("/sys/bus/platform/devices/node{}-power/state", node_id);
    tokio::fs::write(sys_path, node_value).await
}

fn fallback_if_not_exist(sysfs: &str, fallback: &str) -> PathBuf {
    let mut sysfs = PathBuf::from_str(sysfs).expect("valid utf8 path");
    if !sysfs.exists() {
        sysfs = PathBuf::from_str(fallback).expect("valid utf8 path");
        tracing::info!("power led: falling back to {}", fallback);
    }
    sysfs
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserve_each_slot_at_gpio_request_time() {
        for mask in 0u8..16 {
            let levels = initial_levels(|id| {
                Ok(if mask & (1 << (id - 1)) != 0 {
                    "enabled\n"
                } else {
                    "disabled\n"
                }
                .into())
            })
            .unwrap();
            for (i, value) in levels.into_iter().enumerate() {
                assert_eq!(value, (mask & (1 << i)) != 0);
            }
        }
    }
    #[test]
    fn unknown_or_missing_slot_must_not_default_low() {
        assert!(initial_levels(|_| Ok("unknown".into())).is_err());
        assert!(initial_levels(|_| Err(std::io::ErrorKind::NotFound.into())).is_err());
    }
}

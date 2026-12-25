use super::bmc_info::cpu_temperature_millicelsius;
use anyhow::{ensure, Context};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tokio::fs;

const THERMAL: &str = "/sys/class/thermal";
const FAN: &str = "/sys/bus/platform/drivers/pwm-fan/system-fan";
const FULL_SPEED_MILLICELSIUS: i32 = 85_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FanPoint {
    pub temperature_c: u8,
    pub pwm_percent: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FanCurve {
    pub enabled: bool,
    pub points: Vec<FanPoint>,
}

impl Default for FanCurve {
    fn default() -> Self {
        Self {
            enabled: false,
            points: [(35, 25), (50, 40), (65, 65), (80, 100)]
                .map(|(temperature_c, pwm_percent)| FanPoint {
                    temperature_c,
                    pwm_percent,
                })
                .into(),
        }
    }
}

impl FanCurve {
    pub fn validate(&self) -> anyhow::Result<()> {
        ensure!((2..=8).contains(&self.points.len()), "Use 2 to 8 points");
        ensure!(
            self.points.iter().all(|p| i32::from(p.temperature_c) * 1000
                <= FULL_SPEED_MILLICELSIUS
                && p.pwm_percent <= 100),
            "Temperatures must be within 0–85 °C and PWM within 0–100%"
        );
        ensure!(
            self.points
                .windows(2)
                .all(|p| p[0].temperature_c < p[1].temperature_c
                    && p[0].pwm_percent <= p[1].pwm_percent),
            "Temperatures must increase and PWM must not decrease"
        );
        Ok(())
    }

    fn duty(&self, temperature: Option<i32>) -> u32 {
        let Some(temperature) = temperature.filter(|&t| t < FULL_SPEED_MILLICELSIUS) else {
            return 255;
        };
        let percentage = self
            .points
            .windows(2)
            .find_map(|p| {
                let low = i32::from(p[0].temperature_c) * 1000;
                let high = i32::from(p[1].temperature_c) * 1000;
                (temperature <= high).then(|| {
                    let fraction = f64::from((temperature - low).max(0)) / f64::from(high - low);
                    f64::from(p[0].pwm_percent)
                        + fraction * f64::from(p[1].pwm_percent - p[0].pwm_percent)
                })
            })
            .or_else(|| self.points.last().map(|p| f64::from(p.pwm_percent)))
            .unwrap_or(100.0);
        (percentage * 255.0 / 100.0).ceil() as u32
    }
}

pub async fn pwm_cooling_device() -> Option<PathBuf> {
    fs::metadata(FAN).await.ok()?;
    let mut entries = fs::read_dir(THERMAL).await.ok()?;
    let mut found = None;
    while let Some(entry) = entries.next_entry().await.ok()? {
        if !entry
            .file_name()
            .as_encoded_bytes()
            .starts_with(b"cooling_device")
        {
            continue;
        }
        let path = entry.path();
        if fs::read_to_string(path.join("type"))
            .await
            .is_ok_and(|kind| kind.trim() == "pwm-fan")
        {
            // A cooling device's type alone cannot distinguish multiple PWM fans.
            if found.is_some() {
                return None;
            }
            found = Some(path);
        }
    }
    found
}

pub struct PwmFan {
    cooling: PathBuf,
    levels: Vec<u32>,
}

impl PwmFan {
    pub async fn detect() -> Option<Self> {
        let cooling = pwm_cooling_device().await?;
        let levels = fs::read(Path::new(FAN).join("of_node/cooling-levels"))
            .await
            .ok()?;
        let chunks = levels.chunks_exact(4);
        if !chunks.remainder().is_empty() {
            return None;
        }
        let levels: Vec<u32> = chunks
            .map(|bytes| u32::from_be_bytes(bytes.try_into().expect("four-byte DT cell")))
            .collect();
        let max_state = fs::read_to_string(cooling.join("max_state")).await.ok()?;
        let max_state: usize = max_state.trim().parse().ok()?;
        (max_state > 0
            && levels.len().checked_sub(1) == Some(max_state)
            && levels.windows(2).all(|p| p[0] <= p[1])
            && levels[max_state] <= 255)
            .then_some(Self { cooling, levels })
    }

    pub async fn update(&self, curve: &FanCurve) -> anyhow::Result<()> {
        let temperature = cpu_temperature_millicelsius(Path::new(THERMAL)).await;
        let wanted = curve.duty(temperature);
        let state = self
            .levels
            .iter()
            .position(|&level| level >= wanted)
            .unwrap_or(self.levels.len() - 1);
        self.set_state(state).await
    }

    pub async fn set_state(&self, state: usize) -> anyhow::Result<()> {
        ensure!(state < self.levels.len(), "Invalid PWM fan cooling state");
        fs::write(self.cooling.join("cur_state"), state.to_string())
            .await
            .context("Set PWM fan cooling state")
    }

    pub fn max_state(&self) -> usize {
        self.levels.len() - 1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fan_curve_interpolates_and_defaults_to_full_pwm_without_a_valid_temperature() {
        let curve = FanCurve::default();
        assert!(curve.validate().is_ok());
        assert_eq!(curve.duty(Some(-5_000)), 64);
        assert_eq!(curve.duty(Some(50_000)), 102);
        assert_eq!(curve.duty(Some(57_500)), 134);
        assert_eq!(curve.duty(Some(82_000)), 255);

        let mut curve = curve;
        curve.points.last_mut().unwrap().pwm_percent = 75;
        assert_eq!(curve.duty(Some(84_999)), 192);
        assert_eq!(curve.duty(Some(85_000)), 255);
        assert_eq!(curve.duty(None), 255);
    }

    #[test]
    fn fan_curve_rejects_duplicate_temperatures_and_decreasing_duty() {
        let mut curve = FanCurve::default();
        curve.points[1].temperature_c = curve.points[0].temperature_c;
        assert!(curve.validate().is_err());
        curve.points[1].temperature_c = 50;
        curve.points[1].pwm_percent = curve.points[0].pwm_percent - 1;
        assert!(curve.validate().is_err());
    }
}

//! Concurrency-based scaling, as pure decisions over a snapshot of a
//! release's instances.
//!
//! - A request goes to the ready instance with the fewest requests in
//!   flight that is under `targetConcurrency`.
//! - None is: start another if under `maxInstances` (and the release is not
//!   draining), and wait for it. At the maximum the target is soft: the
//!   least loaded instance takes it.
//! - No instance is ready at all: wait (one is starting, or is started).
//! - Fluid releases stop an instance once it has been idle for the idle
//!   period, down to zero; persistent releases keep `minInstances`.
//!   Switching policy changes only these numbers, never the snapshot.

use std::time::Duration;

use iwh_proto::control::{Scaling, ScalingPolicy};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InstanceLoad {
    pub ready: bool,
    pub in_flight: u32,
    /// How long it has had nothing in flight (zero while busy).
    pub idle_for: Duration,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    /// Send it to the instance at this index.
    Use(usize),
    /// Start another instance for the load to come, and send this request
    /// to the instance at this index now.
    StartAndUse(usize),
    /// Start an instance, then wait for one to be ready.
    StartAndWait,
    /// Wait for an instance that is already starting.
    Wait,
}

/// The floor the policy keeps.
pub fn minimum(scaling: &Scaling) -> u32 {
    match scaling.policy {
        ScalingPolicy::Fluid => 0,
        ScalingPolicy::Persistent => scaling.min_instances.max(1),
    }
}

pub fn maximum(scaling: &Scaling) -> u32 {
    scaling.max_instances.max(minimum(scaling)).max(1)
}

/// Where one more request goes. `waiting` is how many requests are already
/// queued for an instance.
pub fn route(
    instances: &[InstanceLoad],
    starting: u32,
    waiting: u32,
    scaling: &Scaling,
    draining: bool,
) -> Route {
    let target = scaling.target_concurrency.max(1);
    let total = instances.len() as u32 + starting;
    let room = !draining && total < maximum(scaling);
    let load = instances.iter().map(|i| i.in_flight).sum::<u32>() + waiting + 1;
    let wants_more = room && total < load.div_ceil(target);
    let least = instances
        .iter()
        .enumerate()
        .filter(|(_, i)| i.ready)
        .min_by_key(|(_, i)| i.in_flight);
    match least {
        Some((index, l)) if l.in_flight < target => Route::Use(index),
        // Every ready instance is at the target, which is soft: this request
        // takes the least loaded rather than waiting for a cold start.
        Some((index, _)) if wants_more => Route::StartAndUse(index),
        Some((index, _)) => Route::Use(index),
        None if room && (starting == 0 || wants_more) => Route::StartAndWait,
        None => Route::Wait,
    }
}

/// How many instances to start now so the floor holds.
pub fn to_start(running: u32, starting: u32, scaling: &Scaling, draining: bool) -> u32 {
    if draining {
        return 0;
    }
    minimum(scaling).saturating_sub(running + starting)
}

/// Which idle instances to stop: the longest idle first, never below the
/// floor, only once idle for `idle_period`. Above the maximum (a lowered
/// `maxInstances`), idle instances go at once.
pub fn to_stop(instances: &[InstanceLoad], scaling: &Scaling, idle_period: Duration) -> Vec<usize> {
    let floor = minimum(scaling) as usize;
    let ceiling = maximum(scaling) as usize;
    let mut idle: Vec<(usize, Duration)> = instances
        .iter()
        .enumerate()
        .filter(|(_, i)| i.ready && i.in_flight == 0)
        .map(|(n, i)| (n, i.idle_for))
        .collect();
    idle.sort_by_key(|entry| std::cmp::Reverse(entry.1));
    let mut count = instances.len();
    let mut out = Vec::new();
    for (index, idle_for) in idle {
        if count <= floor {
            break;
        }
        if idle_for >= idle_period || count > ceiling {
            out.push(index);
            count -= 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scaling(policy: ScalingPolicy, min: u32, max: u32, target: u32) -> Scaling {
        Scaling {
            policy,
            min_instances: min,
            max_instances: max,
            target_concurrency: target,
            memory_mb: 512,
            cpus: 1.0,
        }
    }

    fn ready(in_flight: u32, idle_secs: u64) -> InstanceLoad {
        InstanceLoad {
            ready: true,
            in_flight,
            idle_for: Duration::from_secs(idle_secs),
        }
    }

    #[test]
    fn routes_to_the_least_loaded_under_target() {
        let s = scaling(ScalingPolicy::Fluid, 0, 5, 10);
        let instances = [ready(4, 0), ready(2, 0), ready(9, 0)];
        assert_eq!(route(&instances, 0, 0, &s, false), Route::Use(1));
    }

    #[test]
    fn a_cold_release_starts_one_and_waits() {
        let s = scaling(ScalingPolicy::Fluid, 0, 5, 10);
        assert_eq!(route(&[], 0, 0, &s, false), Route::StartAndWait);
        assert_eq!(route(&[], 1, 0, &s, false), Route::Wait);
        // A burst queued behind a cold start starts more.
        assert_eq!(route(&[], 1, 10, &s, false), Route::StartAndWait);
        // Draining never starts one.
        assert_eq!(route(&[], 0, 0, &s, true), Route::Wait);
    }

    #[test]
    fn saturation_starts_another_and_overflows_onto_the_least_loaded() {
        let s = scaling(ScalingPolicy::Fluid, 0, 3, 2);
        let full = [ready(2, 0), ready(3, 0)];
        assert_eq!(route(&full, 0, 0, &s, false), Route::StartAndUse(0));
        // One is starting already, which covers the load.
        assert_eq!(route(&full, 1, 0, &s, false), Route::Use(0));
        // At the maximum the target is soft.
        let at_max = [ready(2, 0), ready(3, 0), ready(2, 0)];
        assert_eq!(route(&at_max, 0, 0, &s, false), Route::Use(0));
    }

    #[test]
    fn floors_by_policy() {
        let fluid = scaling(ScalingPolicy::Fluid, 3, 5, 10);
        assert_eq!(minimum(&fluid), 0);
        assert_eq!(to_start(0, 0, &fluid, false), 0);
        let persistent = scaling(ScalingPolicy::Persistent, 2, 5, 10);
        assert_eq!(to_start(0, 0, &persistent, false), 2);
        assert_eq!(to_start(1, 1, &persistent, false), 0);
        assert_eq!(to_start(0, 0, &persistent, true), 0);
        // Persistent with a zero minimum still keeps one.
        assert_eq!(minimum(&scaling(ScalingPolicy::Persistent, 0, 5, 10)), 1);
    }

    #[test]
    fn idle_instances_stop_down_to_the_floor() {
        let period = Duration::from_secs(300);
        let fluid = scaling(ScalingPolicy::Fluid, 0, 5, 10);
        let instances = [ready(0, 400), ready(1, 0), ready(0, 100), ready(0, 900)];
        assert_eq!(to_stop(&instances, &fluid, period), vec![3, 0]);

        let persistent = scaling(ScalingPolicy::Persistent, 3, 5, 10);
        assert_eq!(to_stop(&instances, &persistent, period), vec![3]);

        // A lowered maximum sheds idle instances without waiting.
        let lowered = scaling(ScalingPolicy::Fluid, 0, 2, 10);
        assert_eq!(to_stop(&instances, &lowered, period), vec![3, 0]);
        let lowered = scaling(ScalingPolicy::Fluid, 0, 1, 10);
        assert_eq!(to_stop(&instances, &lowered, period), vec![3, 0, 2]);
    }
}

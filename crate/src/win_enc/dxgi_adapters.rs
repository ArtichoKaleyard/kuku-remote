//! Windows DXGI hardware GPU adapter enumeration & LUID lookup (`docs/37`).

use std::collections::HashMap;
use windows::core::Interface;
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE, IDXGIAdapter, IDXGIFactory1,
};

use super::{AdapterFingerprint, WinAdapterCandidate};

#[inline]
pub(crate) fn pack_luid(high: i32, low: u32) -> u64 {
    ((high as u32 as u64) << 32) | u64::from(low)
}

/// Enumerates all hardware DXGI adapters (skipping WARP/software adapters) and assigns a
/// deterministic [`AdapterFingerprint::ordinal_within_model`] per `(vendor_id, device_id, subsys_id)`.
pub(crate) fn enumerate_hardware_adapters() -> Vec<WinAdapterCandidate> {
    let mut out = Vec::new();
    let mut model_counts: HashMap<(u32, u32, u32), u32> = HashMap::new();
    unsafe {
        let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory1>() else {
            return out;
        };
        let mut idx = 0u32;
        while let Ok(ad1) = factory.EnumAdapters1(idx) {
            idx += 1;
            let Ok(desc) = ad1.GetDesc1() else {
                continue;
            };
            if (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32) != 0 {
                continue;
            }
            let end_pos = desc
                .Description
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(desc.Description.len());
            let adapter_name = String::from_utf16_lossy(&desc.Description[..end_pos])
                .trim()
                .to_owned();
            let model_key = (desc.VendorId, desc.DeviceId, desc.SubSysId);
            let ordinal = model_counts.entry(model_key).or_insert(0);
            let ord_val = *ordinal;
            *ordinal += 1;

            let luid = pack_luid(desc.AdapterLuid.HighPart, desc.AdapterLuid.LowPart);
            let has_display_output = ad1.EnumOutputs(0).is_ok();
            let dedicated_vram_mb = (desc.DedicatedVideoMemory as u64) / (1024 * 1024);

            out.push(WinAdapterCandidate {
                luid,
                fingerprint: AdapterFingerprint {
                    vendor_id: desc.VendorId,
                    device_id: desc.DeviceId,
                    subsys_id: desc.SubSysId,
                    adapter_name,
                    ordinal_within_model: ord_val,
                },
                dedicated_vram_mb,
                has_display_output,
            });
        }
    }
    out
}

/// Locates a live `IDXGIAdapter` handle matching the given volatile DXGI `LUID`.
pub(crate) fn find_dxgi_adapter_by_luid(luid_u64: u64) -> Option<IDXGIAdapter> {
    let low = (luid_u64 & 0xFFFF_FFFF) as u32;
    let high = (luid_u64 >> 32) as i32;
    unsafe {
        let factory = CreateDXGIFactory1::<IDXGIFactory1>().ok()?;
        let mut idx = 0u32;
        while let Ok(ad1) = factory.EnumAdapters1(idx) {
            idx += 1;
            if let Ok(desc) = ad1.GetDesc1()
                && desc.AdapterLuid.LowPart == low
                && desc.AdapterLuid.HighPart == high
            {
                return ad1.cast::<IDXGIAdapter>().ok();
            }
        }
    }
    None
}

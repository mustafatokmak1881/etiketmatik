use crate::models::ChangeItem;
use chrono::Local;
use encoding_rs::WINDOWS_1254;

/// Builds a clean ESC/POS receipt for Star TSP100 (and compatible) printers.
/// Uses Windows-1254 (Turkish) code page for correct İ, ğ, ü, ş, ö, ç characters.
pub fn build_price_change_receipt(items: &[ChangeItem]) -> Vec<u8> {
    let mut buf: Vec<u8> = Vec::with_capacity(2048);

    // ESC @ Initialize
    buf.extend_from_slice(&[0x1B, 0x40]);

    // Select code page Windows-1254 / Turkish (Star / most ESC-POS: n=16 or 0x10 for some, but we use common 0x12 for PC857 alternative; Windows-1254 is widely supported as 0x10 or via FS)
    // Standard: ESC t n  where n=16 (Windows-1254 on many printers including Star)
    buf.extend_from_slice(&[0x1B, 0x74, 16]);

    // Center align
    buf.extend_from_slice(&[0x1B, 0x61, 1]);

    // Double width + height for title
    buf.extend_from_slice(&[0x1D, 0x21, 0x11]);
    push_text(&mut buf, "ETIKET ASISTAN");
    buf.push(0x0A);

    // Normal size
    buf.extend_from_slice(&[0x1D, 0x21, 0x00]);
    push_text(&mut buf, "Fiyat Degisim ve Guncelleme Fisi");
    buf.push(0x0A);

    // Left align
    buf.extend_from_slice(&[0x1B, 0x61, 0]);

    // Separator
    push_text(&mut buf, "--------------------------------");
    buf.push(0x0A);

    let now = Local::now().format("%d.%m.%Y %H:%M").to_string();
    push_text(&mut buf, &format!("Tarih: {}", now));
    buf.push(0x0A);
    push_text(&mut buf, &format!("Toplam Kalem: {}", items.len()));
    buf.push(0x0A);
    push_text(&mut buf, "--------------------------------");
    buf.push(0x0A);
    buf.push(0x0A);

    for (idx, item) in items.iter().enumerate() {
        // Index + status
        let status_label = match item.status.as_str() {
            "Zamlı" => "[ZAM]",
            "İndirim" => "[INDIRIM]",
            "Yeni Ürün" => "[YENI]",
            _ => "[DEG]",
        };
        push_text(&mut buf, &format!("{}. {}", idx + 1, status_label));
        buf.push(0x0A);

        // Product name (truncate to ~32 chars for 80mm paper)
        let name = if item.name.chars().count() > 30 {
            let t: String = item.name.chars().take(28).collect();
            format!("{}..", t)
        } else {
            item.name.clone()
        };
        push_text(&mut buf, &name);
        buf.push(0x0A);

        // Barcode
        push_text(&mut buf, &format!("Barkod: {}", item.barcode));
        buf.push(0x0A);

        // Prices
        match item.old_price {
            Some(old) => {
                let diff = item.new_price - old;
                let pct = if old != 0.0 {
                    (diff / old) * 100.0
                } else {
                    0.0
                };
                push_text(
                    &mut buf,
                    &format!(
                        "Eski: {:.2}  Yeni: {:.2}  ({:+.1}%)",
                        old, item.new_price, pct
                    ),
                );
            }
            None => {
                push_text(&mut buf, &format!("Yeni Fiyat: {:.2} TL", item.new_price));
            }
        }
        buf.push(0x0A);
        push_text(&mut buf, "--------------------------------");
        buf.push(0x0A);
    }

    buf.push(0x0A);
    // Center
    buf.extend_from_slice(&[0x1B, 0x61, 1]);
    push_text(&mut buf, "Kontrol edip guncelleyin");
    buf.push(0x0A);
    push_text(&mut buf, "EtiketAsistan");
    buf.push(0x0A);
    buf.push(0x0A);

    // Feed + partial cut (Star TSP100 supports GS V)
    buf.extend_from_slice(&[0x1D, 0x56, 0x00]); // Full cut
    // Alternative for some: ESC i or ESC m
    buf.extend_from_slice(&[0x1B, 0x64, 4]); // Feed 4 lines

    buf
}

fn push_text(buf: &mut Vec<u8>, text: &str) {
    let (encoded, _, _) = WINDOWS_1254.encode(text);
    buf.extend_from_slice(&encoded);
}

/// Attempts to send raw bytes to a Star TSP100 (or any raw printer).
/// On Windows tries to open a printer whose name contains "TSP" or "Star".
/// Falls back to writing a .bin file in the app data dir for manual send.
pub fn send_raw_to_printer(data: &[u8]) -> Result<String, String> {
    #[cfg(windows)]
    {
        if let Ok(msg) = send_windows_raw(data) {
            return Ok(msg);
        }
    }

    // Fallback: save to file so user can send manually or via Star utility
    let mut path = dirs::data_local_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
    path.push("EtiketAsistan");
    std::fs::create_dir_all(&path).ok();
    path.push("son_fis_raw.bin");
    std::fs::write(&path, data).map_err(|e| format!("Dosya yazılamadı: {}", e))?;
    Ok(format!(
        "Yazıcıya doğrudan gönderilemedi. Ham veri kaydedildi: {}",
        path.display()
    ))
}

#[cfg(windows)]
fn send_windows_raw(data: &[u8]) -> Result<String, String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Graphics::Printing::{
        ClosePrinter, EndDocPrinter, EndPagePrinter, OpenPrinterW, StartDocPrinterW,
        StartPagePrinter, WritePrinter, DOC_INFO_1W, PRINTER_DEFAULTS,
    };

    // Try common Star TSP100 printer names
    let candidates = [
        "Star TSP100 Cutter (TSP143)",
        "Star TSP100",
        "TSP100",
        "TSP143",
        "Star",
    ];

    for name in &candidates {
        if let Ok(msg) = try_print_to_named(name, data) {
            return Ok(msg);
        }
    }

    Err("Uygun Star TSP yazıcısı bulunamadı".into())
}

#[cfg(windows)]
fn try_print_to_named(printer_name: &str, data: &[u8]) -> Result<String, String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Graphics::Printing::{
        ClosePrinter, EndDocPrinter, EndPagePrinter, OpenPrinterW, StartDocPrinterW,
        StartPagePrinter, WritePrinter, DOC_INFO_1W,
    };

    let wide: Vec<u16> = OsStr::new(printer_name)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let mut handle = HANDLE::default();
    let open_result = unsafe { OpenPrinterW(PCWSTR(wide.as_ptr()), &mut handle, None) };
    if open_result.is_err() || handle.is_invalid() {
        return Err("OpenPrinter failed".into());
    }

    let doc_name: Vec<u16> = OsStr::new("EtiketAsistan Fiyat Fisi")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let dtype: Vec<u16> = OsStr::new("RAW")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let doc_info = DOC_INFO_1W {
        pDocName: PCWSTR(doc_name.as_ptr()),
        pOutputFile: PCWSTR::null(),
        pDatatype: PCWSTR(dtype.as_ptr()),
    };

    let job = unsafe { StartDocPrinterW(handle, 1, &doc_info) };
    if job == 0 {
        unsafe { ClosePrinter(handle) };
        return Err("StartDocPrinter failed".into());
    }

    if unsafe { StartPagePrinter(handle) }.is_err() {
        unsafe {
            EndDocPrinter(handle);
            ClosePrinter(handle);
        }
        return Err("StartPagePrinter failed".into());
    }

    let mut written = 0u32;
    let write_ok = unsafe {
        WritePrinter(
            handle,
            data.as_ptr() as *const _,
            data.len() as u32,
            &mut written,
        )
    };

    unsafe {
        let _ = EndPagePrinter(handle);
        let _ = EndDocPrinter(handle);
        let _ = ClosePrinter(handle);
    }

    if write_ok.is_err() || written == 0 {
        return Err("WritePrinter failed".into());
    }

    Ok(format!(
        "Başarıyla yazdırıldı ({} byte) -> {}",
        written, printer_name
    ))
}

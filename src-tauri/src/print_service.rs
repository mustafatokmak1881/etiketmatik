use crate::models::ChangeItem;
use chrono::Local;

/// Builds a clean ESC/POS receipt for Star TSP100 (and compatible) printers.
/// Uses CP857 (Turkish) code page — correct for Star TSP100.
pub fn build_price_change_receipt(items: &[ChangeItem]) -> Vec<u8> {
    let mut buf: Vec<u8> = Vec::with_capacity(2048);

    // ESC @ Initialize
    buf.extend_from_slice(&[0x1B, 0x40]);

    // Select code page PC857 Turkish (n=18) — Star TSP100 standard
    buf.extend_from_slice(&[0x1B, 0x74, 18]);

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
        let status_label = match item.status.as_str() {
            "Zamlı" => "[ZAM]",
            "İndirim" => "[INDIRIM]",
            "Yeni Ürün" => "[YENI]",
            _ => "[DEG]",
        };
        push_text(&mut buf, &format!("{}. {}", idx + 1, status_label));
        buf.push(0x0A);

        let name = if item.name.chars().count() > 30 {
            let t: String = item.name.chars().take(28).collect();
            format!("{}..", t)
        } else {
            item.name.clone()
        };
        push_text(&mut buf, &name);
        buf.push(0x0A);

        push_text(&mut buf, &format!("Barkod: {}", item.barcode));
        buf.push(0x0A);

        match item.old_price {
            Some(old) => {
                let diff = item.new_price - old;
                let pct = if old != 0.0 { (diff / old) * 100.0 } else { 0.0 };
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
    buf.extend_from_slice(&[0x1B, 0x61, 1]);
    push_text(&mut buf, "Kontrol edip guncelleyin");
    buf.push(0x0A);
    push_text(&mut buf, "EtiketAsistan");
    buf.push(0x0A);
    buf.push(0x0A);

    // Full cut
    buf.extend_from_slice(&[0x1D, 0x56, 0x00]);
    buf.extend_from_slice(&[0x1B, 0x64, 3]);

    buf
}

/// Encode text to CP857 (IBM Code Page 857 - Turkish) for Star TSP100.
/// Falls back to ASCII replacement for unknown chars.
fn push_text(buf: &mut Vec<u8>, text: &str) {
    for ch in text.chars() {
        let b = match ch {
            // ASCII range
            c if c.is_ascii() => c as u8,

            // Turkish lowercase
            'ç' => 0x87,
            'ğ' => 0xA7,
            'ı' => 0x8D,
            'ö' => 0x94,
            'ş' => 0x9F,
            'ü' => 0x81,

            // Turkish uppercase
            'Ç' => 0x80,
            'Ğ' => 0xA6,
            'İ' => 0x98,
            'Ö' => 0x99,
            'Ş' => 0x9E,
            'Ü' => 0x9A,

            // Common extras
            '£' => 0x9C,
            '€' => b'E', // no euro in CP857, approximate
            '°' => 0xF8,
            '±' => 0xF1,

            // Fallback: closest ASCII or ?
            c => {
                // Try simple transliteration
                match c {
                    'â' | 'á' | 'à' => b'a',
                    'ê' | 'é' | 'è' => b'e',
                    'î' | 'í' => b'i',
                    'ô' | 'ó' => b'o',
                    'û' | 'ú' => b'u',
                    _ => b'?',
                }
            }
        };
        buf.push(b);
    }
}

/// Attempts to send raw bytes to a Star TSP100.
/// On Windows tries common Star printer names via RAW spooler.
/// Always falls back to writing a .bin file.
pub fn send_raw_to_printer(data: &[u8]) -> Result<String, String> {
    #[cfg(windows)]
    {
        if let Ok(msg) = send_windows_raw(data) {
            return Ok(msg);
        }
    }

    let mut path = dirs::data_local_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
    path.push("EtiketAsistan");
    std::fs::create_dir_all(&path).ok();
    path.push("son_fis_raw.bin");
    std::fs::write(&path, data).map_err(|e| format!("Dosya yazılamadı: {}", e))?;
    Ok(format!(
        "Yazıcıya doğrudan gönderilemedi. Ham veri kaydedildi:\n{}",
        path.display()
    ))
}

#[cfg(windows)]
fn send_windows_raw(data: &[u8]) -> Result<String, String> {
    let candidates = [
        "Star TSP100 Cutter (TSP143)",
        "Star TSP100 Cutter",
        "Star TSP100",
        "TSP100",
        "TSP143",
        "Star Micronics",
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
    use windows::core::{PCWSTR, PWSTR};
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
    unsafe {
        OpenPrinterW(PCWSTR(wide.as_ptr()), &mut handle, None)
            .map_err(|_| "OpenPrinter failed".to_string())?;
    }
    if handle.is_invalid() {
        return Err("OpenPrinter returned invalid handle".into());
    }

    let mut doc_name: Vec<u16> = OsStr::new("EtiketAsistan Fiyat Fisi")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut dtype: Vec<u16> = OsStr::new("RAW")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let doc_info = DOC_INFO_1W {
        pDocName: PWSTR(doc_name.as_mut_ptr()),
        pOutputFile: PWSTR::null(),
        pDatatype: PWSTR(dtype.as_mut_ptr()),
    };

    let job = unsafe { StartDocPrinterW(handle, 1, &doc_info) };
    if job == 0 {
        unsafe {
            let _ = ClosePrinter(handle);
        }
        return Err("StartDocPrinter failed".into());
    }

    let page_ok = unsafe { StartPagePrinter(handle) };
    if !page_ok.as_bool() {
        unsafe {
            let _ = EndDocPrinter(handle);
            let _ = ClosePrinter(handle);
        }
        return Err("StartPagePrinter failed".into());
    }

    let mut written = 0u32;
    let write_ok = unsafe {
        WritePrinter(
            handle,
            data.as_ptr() as *const core::ffi::c_void,
            data.len() as u32,
            &mut written,
        )
    };

    unsafe {
        let _ = EndPagePrinter(handle);
        let _ = EndDocPrinter(handle);
        let _ = ClosePrinter(handle);
    }

    if !write_ok.as_bool() || written == 0 {
        return Err("WritePrinter failed".into());
    }

    Ok(format!(
        "Başarıyla yazdırıldı ({} byte) -> {}",
        written, printer_name
    ))
}

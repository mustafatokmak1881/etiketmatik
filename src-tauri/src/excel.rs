use crate::models::Product;
use calamine::{open_workbook_auto, Data, Reader, Sheets};
use std::collections::HashMap;
use std::path::Path;

/// Normalize header text for flexible column matching
fn normalize_header(h: &str) -> String {
    let mut s = h.trim().to_lowercase();
    for c in [' ', '-', '.', '/', '\\', '(', ')', '\u{00a0}'] {
        s = s.replace(c, "");
    }
    s = s.replace("ı", "i");
    s = s.replace("ğ", "g");
    s = s.replace("ü", "u");
    s = s.replace("ş", "s");
    s = s.replace("ö", "o");
    s = s.replace("ç", "c");
    s = s.replace("İ", "i");
    s = s.replace("Ý", "i"); // mojibake İ
    s = s.replace("ð", "g"); // mojibake ğ
    s
}

fn find_column(headers: &[String], candidates: &[&str]) -> Option<usize> {
    // Aday listesindeki önceliğe göre ara: ilk eşleşen aday kazanır.
    // Böylece "perakende" / "tavsiye..." alış fiyatından önce seçilir.
    for c in candidates {
        for (i, h) in headers.iter().enumerate() {
            let n = normalize_header(h);
            if n == *c || n.contains(c) {
                return Some(i);
            }
        }
    }
    None
}

/// Repair classic Turkish mojibake:
/// Windows-1254 bytes that were incorrectly decoded as Latin-1 / Windows-1252.
/// Examples: İ→Ý, ı→ý, ğ→ð, ş→þ, Ğ→Ð, Ş→Þ
fn repair_turkish(s: &str) -> String {
    // Quick check: if none of the typical mojibake markers, return as-is
    let has_mojibake = s.chars().any(|c| {
        matches!(
            c,
            'Ý' | 'ý' | 'ð' | 'Ð' | 'þ' | 'Þ' | 'Ã' | 'Ä' | 'Â'
        )
    });
    if !has_mojibake {
        return s.to_string();
    }

    // Re-interpret Latin-1 codepoints as Windows-1254 bytes
    let bytes: Vec<u8> = s
        .chars()
        .map(|c| {
            let u = c as u32;
            if u <= 0xFF {
                u as u8
            } else {
                // keep multi-byte unicode as-is later; for now mark
                0x3F // ?
            }
        })
        .collect();

    // Manual Windows-1254 decode for Turkish range
    let mut out = String::with_capacity(s.len());
    for &b in &bytes {
        let ch = match b {
            // Windows-1254 Turkish mappings
            0xD0 => 'Ğ',
            0xDD => 'İ',
            0xDE => 'Ş',
            0xF0 => 'ğ',
            0xFD => 'ı',
            0xFE => 'ş',
            0xC7 => 'Ç',
            0xE7 => 'ç',
            0xD6 => 'Ö',
            0xF6 => 'ö',
            0xDC => 'Ü',
            0xFC => 'ü',
            // Latin-1 / common that stayed the same
            b if b < 0x80 => b as char,
            // Other Windows-1254 / Latin-1 printable
            0xA0..=0xFF => {
                // Try as Latin-1 for non-Turkish specials
                char::from_u32(b as u32).unwrap_or('?')
            }
            _ => '?',
        };
        out.push(ch);
    }

    // If original had real Unicode beyond Latin-1 mixed in, prefer a safer path:
    // only replace known bad pairs in-place
    if out.contains('?') && s.chars().any(|c| (c as u32) > 0xFF) {
        return s
            .chars()
            .map(|c| match c {
                'Ý' => 'İ',
                'ý' => 'ı',
                'ð' => 'ğ',
                'Ð' => 'Ğ',
                'þ' => 'ş',
                'Þ' => 'Ş',
                other => other,
            })
            .collect();
    }

    out
}

fn cell_to_string(cell: &Data) -> String {
    let raw = match cell {
        Data::String(s) => s.trim().to_string(),
        Data::Float(f) => {
            if f.fract() == 0.0 {
                format!("{:.0}", f)
            } else {
                format!("{}", f)
            }
        }
        Data::Int(i) => i.to_string(),
        Data::Bool(b) => b.to_string(),
        Data::DateTime(dt) => format!("{:?}", dt),
        Data::DateTimeIso(s) => s.clone(),
        Data::DurationIso(s) => s.clone(),
        Data::Error(_) => String::new(),
        Data::Empty => String::new(),
    };
    repair_turkish(&raw)
}

fn cell_to_f64(cell: &Data) -> Option<f64> {
    match cell {
        Data::Float(f) => Some(*f),
        Data::Int(i) => Some(*i as f64),
        Data::String(s) => {
            let cleaned = s
                .trim()
                .replace(',', ".")
                .replace(" TL", "")
                .replace("₺", "")
                .replace(" ", "");
            cleaned.parse::<f64>().ok()
        }
        _ => None,
    }
}

fn score_header_row(row: &[Data]) -> i32 {
    let headers: Vec<String> = row.iter().map(cell_to_string).collect();
    let mut score = 0i32;

    let barcode_cands = ["barkod", "barcode", "ean", "ean13", "gtin"];
    let stock_cands = ["stokkodu", "stok", "kod", "stockcode", "sku", "stokkod"];
    let name_cands = ["urunadi", "urun", "ad", "name", "product", "aciklama"];
    let price_cands = [
        "fiyat", "price", "perakende", "satis", "alis", "birimfiyat", "tutar",
        "satisfiyati", "alisfiyati", "perakendefiyat", "yenifiyat", "fiyati",
    ];

    if find_column(&headers, &barcode_cands).is_some() {
        score += 10;
    }
    if find_column(&headers, &stock_cands).is_some() {
        score += 8;
    }
    if find_column(&headers, &name_cands).is_some() {
        score += 6;
    }
    if find_column(&headers, &price_cands).is_some() {
        score += 6;
    }
    score
}


/// Parse an Excel file into a list of Product.
/// `mapping` ile sabit sütun indeksleri verilebilir (1-tabanlı).
/// 0 olan alanlar otomatik tespit edilir.
pub fn parse_excel(
    path: &Path,
    mapping: &crate::models::ColumnMapping,
) -> Result<Vec<Product>, String> {
    let mut workbook: Sheets<_> =
        open_workbook_auto(path).map_err(|e| format!("Excel açılamadı: {}", e))?;

    let sheet_names = workbook.sheet_names().to_vec();
    if sheet_names.is_empty() {
        return Err("Excel dosyasında sayfa bulunamadı.".into());
    }

    let range = workbook
        .worksheet_range(&sheet_names[0])
        .map_err(|e| format!("Sayfa okunamadı: {}", e))?;

    let all_rows: Vec<Vec<Data>> = range.rows().map(|r| r.to_vec()).collect();
    if all_rows.is_empty() {
        return Err("Excel boş görünüyor.".into());
    }

    // ── Başlama satırı (1-tabanlı → 0-tabanlı indeks) ──
    // start_row > 0 → veri bu satırdan başlar; başlık = bir önceki satır (varsa)
    // start_row == 0 → otomatik başlık tarama (eski davranış)
    let has_manual_cols = mapping.barcode_col > 0
        || mapping.stock_col > 0
        || mapping.name_col > 0
        || mapping.price_col > 0;

    let (header_idx, data_start_idx): (Option<usize>, usize) = if mapping.start_row > 0 {
        let data_idx = (mapping.start_row as usize).saturating_sub(1);
        if data_idx >= all_rows.len() {
            return Err(format!(
                "Başlama satırı {} dosyada yok (toplam {} satır).",
                mapping.start_row,
                all_rows.len()
            ));
        }
        // Önce bir önceki satırı başlık adayı yap; skor düşükse yakındaki satırlarda en iyi başlığı ara
        let mut hdr: Option<usize> = if data_idx > 0 { Some(data_idx - 1) } else { None };
        if let Some(h) = hdr {
            let sc = score_header_row(&all_rows[h]);
            if sc < 10 {
                // Zayıf başlık → data_idx öncesinde daha iyi bir başlık satırı ara
                let mut best_idx = h;
                let mut best_score = sc;
                let from = data_idx.saturating_sub(8);
                for i in from..data_idx {
                    let score = score_header_row(&all_rows[i]);
                    if score > best_score {
                        best_score = score;
                        best_idx = i;
                    }
                }
                if best_score >= 10 {
                    hdr = Some(best_idx);
                }
            }
        }
        (hdr, data_idx)
    } else if has_manual_cols {
        // Kullanıcı sütun numarası girdi → satır 1 başlık, veri 2'den
        if all_rows.len() > 1 {
            (Some(0), 1)
        } else {
            (None, 0)
        }
    } else {
        let mut best_idx = 0usize;
        let mut best_score = -1i32;
        let scan_limit = all_rows.len().min(30);
        for i in 0..scan_limit {
            let score = score_header_row(&all_rows[i]);
            if score > best_score {
                best_score = score;
                best_idx = i;
            }
        }
        (Some(best_idx), best_idx + 1)
    };

    let headers: Vec<String> = match header_idx {
        Some(idx) if idx < all_rows.len() => {
            all_rows[idx].iter().map(cell_to_string).collect()
        }
        _ => Vec::new(),
    };

    // ── Sütun indeksleri (0-tabanlı) ──
    let to_idx = |one_based: u32| -> Option<usize> {
        if one_based == 0 {
            None
        } else {
            Some((one_based as usize).saturating_sub(1))
        }
    };

    let barcode_col = to_idx(mapping.barcode_col).or_else(|| {
        find_column(
            &headers,
            &[
                "barkod", "barcode", "ean", "ean13", "gtin", "barkodno", "barkodnumarasi",
            ],
        )
    });

    let stock_col = to_idx(mapping.stock_col).or_else(|| {
        find_column(
            &headers,
            &[
                "stokkodu", "stokkod", "stok", "kod", "stockcode", "stock", "urunkodu", "sku",
                "kodu",
            ],
        )
    });

    let name_col = to_idx(mapping.name_col).or_else(|| {
        find_column(
            &headers,
            &[
                "urunadi", "urun", "ad", "name", "product", "aciklama", "malzeme", "tanim",
            ],
        )
    });

    let price_col = to_idx(mapping.price_col).or_else(|| {
        find_column(
            &headers,
            &[
                "tavsiyeedilenperakende", "perakende", "satisfiyati", "satis", "retail",
                "birimalisfiyati", "alisfiyati", "alis", "birimfiyat", "fiyat", "price",
                "tutar", "unitprice", "yenifiyat", "fiyati",
            ],
        )
    });

    let col_count = headers.len().max(
        all_rows.iter().map(|r| r.len()).max().unwrap_or(0)
    );

    // Manuel verilen sütun no aralık kontrolü
    let check_range = |label: &str, one_based: u32, resolved: Option<usize>| -> Result<(), String> {
        if one_based == 0 {
            return Ok(());
        }
        let idx = (one_based as usize).saturating_sub(1);
        if idx >= col_count {
            return Err(format!(
                "{} sütunu {} olarak ayarlandı ama satırda en fazla {} sütun var.",
                label, one_based, col_count
            ));
        }
        let _ = resolved;
        Ok(())
    };
    check_range("Barkod", mapping.barcode_col, barcode_col)?;
    check_range("Stok kodu", mapping.stock_col, stock_col)?;
    check_range("Ürün adı", mapping.name_col, name_col)?;
    check_range("Fiyat", mapping.price_col, price_col)?;

    if name_col.is_none() {
        return Err(
            "Ürün adı sütunu bulunamadı. Ayarlar → Ürün adı sütununa 1, 2, 3... yazın (A=1, B=2).".into(),
        );
    }
    if price_col.is_none() {
        return Err(
            "Fiyat sütunu bulunamadı. Ayarlar → Fiyat sütununa 1, 2, 3... yazın (A=1, B=2).".into(),
        );
    }

    // Kullanılan sütun özeti (1-tabanlı)
    let used = format!(
        "başlama satırı={}, barkod={}, stok={}, ad={}, fiyat={}",
        data_start_idx + 1,
        barcode_col.map(|i| i + 1).unwrap_or(0),
        stock_col.map(|i| i + 1).unwrap_or(0),
        name_col.map(|i| i + 1).unwrap_or(0),
        price_col.map(|i| i + 1).unwrap_or(0),
    );

    let mut products = Vec::new();
    let mut seen = HashMap::new();

    for row in all_rows.iter().skip(data_start_idx) {
        let barcode = barcode_col
            .and_then(|i| row.get(i))
            .map(cell_to_string)
            .unwrap_or_default()
            .trim()
            .to_string();

        let stock_code = stock_col
            .and_then(|i| row.get(i))
            .map(cell_to_string)
            .filter(|s| !s.is_empty());

        let name = name_col
            .and_then(|i| row.get(i))
            .map(cell_to_string)
            .unwrap_or_default()
            .trim()
            .to_string();

        if name.is_empty() {
            continue;
        }

        let price = price_col
            .and_then(|i| row.get(i))
            .and_then(cell_to_f64)
            .unwrap_or(0.0);

        if price <= 0.0 {
            continue;
        }

        // Tekrarlayan barkodları atla
        let key = if !barcode.is_empty() {
            barcode.clone()
        } else {
            format!("N:{}", name)
        };
        if seen.contains_key(&key) {
            continue;
        }
        seen.insert(key, true);

        products.push(Product {
            barcode,
            stock_code,
            name,
            price,
        });
    }

    if products.is_empty() {
        return Err(format!(
            "Hiç ürün okunamadı. Kullanılan eşleme: {}. Sütun numaralarını kontrol edin.",
            used
        ));
    }

    // used bilgisini stdout'a değil, çağıran mesaja taşımak için
    // products ile birlikte dönmüyoruz; lib mesajında sütunları tekrar yazabilir.
    let _ = used;
    Ok(products)
}


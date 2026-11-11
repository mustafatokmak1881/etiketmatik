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
    s
}

fn find_column(headers: &[String], candidates: &[&str]) -> Option<usize> {
    for (i, h) in headers.iter().enumerate() {
        let n = normalize_header(h);
        for c in candidates {
            if n == *c || n.contains(c) {
                return Some(i);
            }
        }
    }
    None
}

fn cell_to_string(cell: &Data) -> String {
    match cell {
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
    }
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
/// Flexible header detection: scans first ~30 rows to find the real header row.
pub fn parse_excel(path: &Path) -> Result<Vec<Product>, String> {
    let mut workbook: Sheets<_> =
        open_workbook_auto(path).map_err(|e| format!("Excel açılamadı: {}", e))?;

    let sheet_names = workbook.sheet_names().to_vec();
    if sheet_names.is_empty() {
        return Err("Excel dosyasında sayfa bulunamadı".into());
    }

    let range = workbook
        .worksheet_range(&sheet_names[0])
        .map_err(|e| format!("Sayfa okunamadı: {}", e))?;

    let all_rows: Vec<_> = range.rows().collect();
    if all_rows.is_empty() {
        return Err("Excel boş görünüyor".into());
    }

    // Find the best header row among the first 30 rows
    let mut best_idx = 0usize;
    let mut best_score = -1i32;
    let scan_limit = all_rows.len().min(30);

    for i in 0..scan_limit {
        let score = score_header_row(all_rows[i]);
        if score > best_score {
            best_score = score;
            best_idx = i;
        }
    }

    if best_score < 10 {
        return Err(
            "Barkod veya Stok Kodu sütunu bulunamadı. Lütfen Excel başlıklarını kontrol edin."
                .into(),
        );
    }

    let header_row = all_rows[best_idx];
    let headers: Vec<String> = header_row.iter().map(cell_to_string).collect();

    let barcode_col = find_column(
        &headers,
        &[
            "barkod", "barcode", "ean", "ean13", "gtin", "barkodno", "barkodnumarasi",
        ],
    );
    let stock_col = find_column(
        &headers,
        &[
            "stokkodu", "stokkod", "stok", "kod", "stockcode", "stock", "urunkodu", "sku",
            "kodu",
        ],
    );
    let name_col = find_column(
        &headers,
        &[
            "urunadi", "urun", "ad", "name", "product", "aciklama", "malzeme", "tanim",
        ],
    );
    // Prefer retail/perakende price, then alış, then generic fiyat
    let price_col = find_column(
        &headers,
        &[
            "tavsiyeedilenperakende", "perakende", "satisfiyati", "satis", "retail",
            "birimalisfiyati", "alisfiyati", "alis", "birimfiyat", "fiyat", "price",
            "tutar", "unitprice", "yenifiyat", "fiyati",
        ],
    );

    if barcode_col.is_none() && stock_col.is_none() {
        return Err(
            "Barkod veya Stok Kodu sütunu bulunamadı. Lütfen Excel başlıklarını kontrol edin."
                .into(),
        );
    }
    if name_col.is_none() {
        return Err("Ürün adı sütunu bulunamadı.".into());
    }
    if price_col.is_none() {
        return Err("Fiyat sütunu bulunamadı.".into());
    }

    let mut products = Vec::new();
    let mut seen = HashMap::new();

    // Data rows start after the header
    for row in all_rows.iter().skip(best_idx + 1) {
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

        let price = price_col
            .and_then(|i| row.get(i))
            .and_then(cell_to_f64)
            .unwrap_or(0.0);

        let key = if !barcode.is_empty() {
            barcode.clone()
        } else if let Some(ref sc) = stock_code {
            sc.clone()
        } else {
            continue;
        };

        if name.is_empty() || price <= 0.0 {
            continue;
        }

        seen.insert(
            key.clone(),
            Product {
                barcode: if barcode.is_empty() {
                    key.clone()
                } else {
                    barcode
                },
                stock_code,
                name,
                price,
            },
        );
    }

    products.extend(seen.into_values());
    if products.is_empty() {
        return Err("Geçerli ürün satırı bulunamadı.".into());
    }
    Ok(products)
}

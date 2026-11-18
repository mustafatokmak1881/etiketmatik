mod models;
mod db;
mod excel;
mod print_service;

use db::Database;
use models::{
    AppSettings, CountReport, CountSession, LabelItem, LoadResult, LowStockItem, PrintResult,
    Product, ScanResult, StockSummary,
};
use once_cell::sync::Lazy;
use std::path::PathBuf;
use std::sync::Mutex;

static DB: Lazy<Mutex<Option<Database>>> = Lazy::new(|| Mutex::new(None));

fn get_db() -> Result<std::sync::MutexGuard<'static, Option<Database>>, String> {
    let mut guard = DB.lock().map_err(|e| e.to_string())?;
    if guard.is_none() {
        let database = Database::new().map_err(|e| format!("Veritabanı açılamadı: {}", e))?;
        *guard = Some(database);
    }
    Ok(guard)
}

// ── Stats & Settings ─────────────────────────────────────────

#[tauri::command]
fn get_db_stats() -> Result<serde_json::Value, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    let count = db.count().map_err(|e| e.to_string())?;
    let summary = db.stock_summary().map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "product_count": count,
        "low_stock_count": summary.low_stock_count,
        "zero_stock_count": summary.zero_stock_count,
        "last_count_date": summary.last_count_date,
    }))
}

#[tauri::command]
fn get_settings() -> Result<AppSettings, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    db.get_app_settings()
}

#[tauri::command]
fn save_settings(settings: AppSettings) -> Result<String, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    db.save_app_settings(&settings)
        .map_err(|e| format!("Ayarlar kaydedilemedi: {}", e))?;
    Ok("Ayarlar kaydedildi.".into())
}

// ── Excel / Labels ───────────────────────────────────────────

#[tauri::command]
fn load_excel(path: String, settings: AppSettings) -> Result<LoadResult, String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err("Dosya bulunamadı".into());
    }

    let guard = get_db()?;
    let db = guard.as_ref().unwrap();

    let mut settings_to_save = settings.clone();
    settings_to_save.last_excel_path = path.clone();
    db.save_app_settings(&settings_to_save)?;

    let products = excel::parse_excel(&p, &settings.columns)?;

    let (inserted, updated) = db
        .upsert_products(&products)
        .map_err(|e| format!("Kayıt hatası: {}", e))?;

    let items: Vec<LabelItem> = products
        .into_iter()
        .map(|p| LabelItem {
            barcode: p.barcode,
            stock_code: p.stock_code,
            name: p.name,
            price: p.price,
            selected: true,
        })
        .collect();

    let total = items.len();
    let cols = &settings.columns;
    Ok(LoadResult {
        items,
        message: format!(
            "{} ürün yüklendi ({} yeni, {} güncellendi) · başlama={} · sütunlar barkod/stok/ad/fiyat = {}/{}/{}/{} (0=otomatik)",
            total, inserted, updated,
            cols.start_row, cols.barcode_col, cols.stock_col, cols.name_col, cols.price_col
        ),
    })
}

#[tauri::command]
fn print_selected(items: Vec<LabelItem>) -> Result<PrintResult, String> {
    let selected: Vec<LabelItem> = items.into_iter().filter(|i| i.selected).collect();
    if selected.is_empty() {
        return Ok(PrintResult {
            success: false,
            message: "Yazdırılacak ürün seçilmedi.".into(),
            printed_count: 0,
        });
    }

    let receipt = print_service::build_price_change_receipt(&selected);
    match print_service::send_raw_to_printer(&receipt) {
        Ok(msg) => Ok(PrintResult {
            success: true,
            message: msg,
            printed_count: selected.len(),
        }),
        Err(e) => Ok(PrintResult {
            success: false,
            message: e,
            printed_count: 0,
        }),
    }
}

#[tauri::command]
fn clear_database() -> Result<String, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    db.clear_all().map_err(|e| e.to_string())?;
    Ok("Veritabanı temizlendi.".into())
}

// ── Product CRUD ─────────────────────────────────────────────

#[tauri::command]
fn list_products(search: Option<String>, limit: Option<i64>) -> Result<Vec<Product>, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    let lim = limit.unwrap_or(500);
    db.list_products(search.as_deref(), lim)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_product(barcode: String) -> Result<Option<Product>, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    db.get_product(&barcode).map_err(|e| e.to_string())
}

#[tauri::command]
fn save_product(product: Product) -> Result<String, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    db.upsert_product(&product)
        .map_err(|e| format!("Ürün kaydedilemedi: {}", e))?;
    Ok("Ürün kaydedildi.".into())
}

#[tauri::command]
fn delete_product(barcode: String) -> Result<String, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    let ok = db.delete_product(&barcode).map_err(|e| e.to_string())?;
    if ok {
        Ok("Ürün silindi.".into())
    } else {
        Err("Ürün bulunamadı.".into())
    }
}

// ── Stock Count ──────────────────────────────────────────────

#[tauri::command]
fn start_stock_count(counted_by: String, notes: Option<String>) -> Result<CountSession, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    let id = db
        .start_count(&counted_by, notes.as_deref())
        .map_err(|e| e.to_string())?;
    db.get_open_count()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Sayım başlatılamadı (id={})", id))
}

#[tauri::command]
fn get_open_count() -> Result<Option<CountSession>, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    db.get_open_count().map_err(|e| e.to_string())
}

#[tauri::command]
fn scan_barcode(count_id: i64, barcode: String, add_qty: Option<f64>) -> Result<ScanResult, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    let qty = add_qty.unwrap_or(1.0);
    let (found, product, counted_qty) = db
        .scan_to_count(count_id, &barcode, qty)
        .map_err(|e| e.to_string())?;

    if !found {
        return Ok(ScanResult {
            found: false,
            product: None,
            counted_qty: 0.0,
            message: format!("Barkod bulunamadı: {}", barcode.trim()),
        });
    }

    let name = product
        .as_ref()
        .map(|p| p.name.clone())
        .unwrap_or_default();
    Ok(ScanResult {
        found: true,
        product,
        counted_qty,
        message: format!("{} → sayılan: {}", name, counted_qty),
    })
}

#[tauri::command]
fn set_count_quantity(count_id: i64, barcode: String, qty: f64) -> Result<String, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    db.set_count_qty(count_id, &barcode, qty)
        .map_err(|e| e.to_string())?;
    Ok("Miktar güncellendi.".into())
}

#[tauri::command]
fn finish_stock_count(count_id: i64) -> Result<CountReport, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    db.finish_count(count_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_count_report(count_id: i64) -> Result<CountReport, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    db.get_count_report(count_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn apply_count_to_stock(count_id: i64, counted_by: String) -> Result<String, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    let n = db
        .apply_count(count_id, &counted_by)
        .map_err(|e| e.to_string())?;
    Ok(format!("{} ürün stoğu güncellendi.", n))
}

#[tauri::command]
fn list_recent_counts(limit: Option<i64>) -> Result<Vec<CountSession>, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    db.list_recent_counts(limit.unwrap_or(20))
        .map_err(|e| e.to_string())
}

// ── Reports ──────────────────────────────────────────────────

#[tauri::command]
fn get_stock_summary() -> Result<StockSummary, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    db.stock_summary().map_err(|e| e.to_string())
}

#[tauri::command]
fn get_low_stock() -> Result<Vec<LowStockItem>, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    db.get_low_stock().map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            get_db_stats,
            get_settings,
            save_settings,
            load_excel,
            print_selected,
            clear_database,
            list_products,
            get_product,
            save_product,
            delete_product,
            start_stock_count,
            get_open_count,
            scan_barcode,
            set_count_quantity,
            finish_stock_count,
            get_count_report,
            apply_count_to_stock,
            list_recent_counts,
            get_stock_summary,
            get_low_stock,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

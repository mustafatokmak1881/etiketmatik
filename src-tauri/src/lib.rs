mod models;
mod db;
mod excel;
mod print_service;

use db::Database;
use models::{AppSettings, LabelItem, LoadResult, PrintResult};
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

#[tauri::command]
fn get_db_stats() -> Result<serde_json::Value, String> {
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    let count = db.count().map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "product_count": count }))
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

/// Tek Excel yükle → ürün listesi.
/// Frontend'teki güncel ayarlar gönderilir; hem parse edilir hem SQLite'a yazılır.
#[tauri::command]
fn load_excel(path: String, settings: AppSettings) -> Result<LoadResult, String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err("Dosya bulunamadı".into());
    }

    let guard = get_db()?;
    let db = guard.as_ref().unwrap();

    // Son yolu ve ekrandaki ayarları kalıcı kaydet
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
            "{} ürün yüklendi ({} yeni, {} güncellendi) · başlama satırı={} · sütunlar: barkod={}, stok={}, ad={}, fiyat={} (0=otomatik)",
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
            clear_database
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

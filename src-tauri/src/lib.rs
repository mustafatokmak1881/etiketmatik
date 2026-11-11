mod models;
mod db;
mod excel;
mod print_service;

use db::Database;
use models::{ChangeItem, CompareResult, ImportResult, PrintResult};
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
fn import_baseline(path: String) -> Result<ImportResult, String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err("Dosya bulunamadı".into());
    }
    let products = excel::parse_excel(&p)?;
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();
    let (inserted, updated) = db
        .upsert_products(&products)
        .map_err(|e| format!("Kayıt hatası: {}", e))?;
    Ok(ImportResult {
        imported: inserted,
        updated,
        message: format!(
            "{} yeni, {} güncellendi. Toplam {} ürün işlendi.",
            inserted,
            updated,
            inserted + updated
        ),
    })
}

#[tauri::command]
fn compare_with_new_list(path: String) -> Result<CompareResult, String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err("Dosya bulunamadı".into());
    }
    let new_products = excel::parse_excel(&p)?;
    let guard = get_db()?;
    let db = guard.as_ref().unwrap();

    let mut items: Vec<ChangeItem> = Vec::new();
    let mut total_changed = 0usize;
    let mut total_new = 0usize;

    for np in &new_products {
        let existing = if !np.barcode.is_empty() {
            db.get_by_barcode(&np.barcode).map_err(|e| e.to_string())?
        } else {
            None
        };

        let existing = match existing {
            Some(e) => Some(e),
            None => {
                if let Some(ref sc) = np.stock_code {
                    db.get_by_stock_code(sc).map_err(|e| e.to_string())?
                } else {
                    None
                }
            }
        };

        match existing {
            Some(old) => {
                if (old.price - np.price).abs() > 0.001 {
                    let status = if np.price > old.price {
                        "Zamlı".to_string()
                    } else {
                        "İndirim".to_string()
                    };
                    items.push(ChangeItem {
                        barcode: np.barcode.clone(),
                        stock_code: np.stock_code.clone(),
                        name: np.name.clone(),
                        old_price: Some(old.price),
                        new_price: np.price,
                        status,
                        selected: true,
                    });
                    total_changed += 1;
                }
            }
            None => {
                items.push(ChangeItem {
                    barcode: np.barcode.clone(),
                    stock_code: np.stock_code.clone(),
                    name: np.name.clone(),
                    old_price: None,
                    new_price: np.price,
                    status: "Yeni Ürün".to_string(),
                    selected: true,
                });
                total_new += 1;
            }
        }
    }

    items.sort_by(|a, b| {
        let order = |s: &str| match s {
            "Yeni Ürün" => 0,
            "Zamlı" => 1,
            "İndirim" => 2,
            _ => 3,
        };
        order(&a.status).cmp(&order(&b.status)).then(a.name.cmp(&b.name))
    });

    Ok(CompareResult {
        items,
        total_changed,
        total_new,
        message: format!(
            "{} fiyat değişen, {} yeni ürün bulundu.",
            total_changed, total_new
        ),
    })
}

#[tauri::command]
fn print_selected(items: Vec<ChangeItem>) -> Result<PrintResult, String> {
    let selected: Vec<ChangeItem> = items.into_iter().filter(|i| i.selected).collect();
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
            import_baseline,
            compare_with_new_list,
            print_selected,
            clear_database
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

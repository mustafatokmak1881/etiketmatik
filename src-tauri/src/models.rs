use serde::{Deserialize, Serialize};

/// Temel ürün kaydı (SQLite + frontend)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Product {
    pub barcode: String,
    pub stock_code: Option<String>,
    pub name: String,
    pub price: f64,
    /// Birim: kg, adet, paket, kutu, gr ...
    #[serde(default = "default_unit")]
    pub unit: String,
    /// Mevcut stok miktarı
    #[serde(default)]
    pub stock_qty: f64,
    /// Kritik stok eşiği (altı uyarı)
    #[serde(default)]
    pub critical_stock: f64,
    #[serde(default)]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub last_counted_at: Option<String>,
    #[serde(default)]
    pub last_counted_by: Option<String>,
}

fn default_unit() -> String {
    "adet".to_string()
}

impl Default for Product {
    fn default() -> Self {
        Self {
            barcode: String::new(),
            stock_code: None,
            name: String::new(),
            price: 0.0,
            unit: "adet".to_string(),
            stock_qty: 0.0,
            critical_stock: 0.0,
            updated_at: None,
            last_counted_at: None,
            last_counted_by: None,
        }
    }
}

/// Etiket listesinde gösterilen satır
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LabelItem {
    pub barcode: String,
    pub stock_code: Option<String>,
    pub name: String,
    pub price: f64,
    pub selected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadResult {
    pub items: Vec<LabelItem>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrintResult {
    pub success: bool,
    pub message: String,
    pub printed_count: usize,
}

/// Excel sütun eşlemesi – 1 tabanlı indeks (kullanıcı için).
/// 0 = otomatik tespit
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnMapping {
    #[serde(alias = "header_row")]
    pub start_row: u32,
    pub barcode_col: u32,
    pub stock_col: u32,
    pub name_col: u32,
    pub price_col: u32,
}

impl Default for ColumnMapping {
    fn default() -> Self {
        Self {
            start_row: 0,
            barcode_col: 0,
            stock_col: 0,
            name_col: 0,
            price_col: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    pub columns: ColumnMapping,
    pub shop_name: String,
    #[serde(default)]
    pub last_excel_path: String,
    /// Telegram bot token (opsiyonel uyarı)
    #[serde(default)]
    pub telegram_bot_token: String,
    /// Telegram chat_id
    #[serde(default)]
    pub telegram_chat_id: String,
    /// WhatsApp numarası (sadece bilgilendirme / harici)
    #[serde(default)]
    pub whatsapp_number: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            columns: ColumnMapping::default(),
            shop_name: "Kuruyemiş Atölyesi".to_string(),
            last_excel_path: String::new(),
            telegram_bot_token: String::new(),
            telegram_chat_id: String::new(),
            whatsapp_number: String::new(),
        }
    }
}

// ── Stok Sayımı ──────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CountSession {
    pub id: i64,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub counted_by: String,
    pub notes: Option<String>,
    pub status: String, // "open" | "finished"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CountLine {
    pub barcode: String,
    pub name: String,
    pub unit: String,
    pub system_qty: f64,
    pub counted_qty: f64,
    pub difference: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CountReport {
    pub session: CountSession,
    pub lines: Vec<CountLine>,
    pub total_system: f64,
    pub total_counted: f64,
    pub missing_count: usize,
    pub excess_count: usize,
    pub match_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanResult {
    pub found: bool,
    pub product: Option<Product>,
    pub counted_qty: f64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockSummary {
    pub total_products: usize,
    pub low_stock_count: usize,
    pub zero_stock_count: usize,
    pub last_count_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LowStockItem {
    pub barcode: String,
    pub name: String,
    pub stock_qty: f64,
    pub critical_stock: f64,
    pub unit: String,
}

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Product {
    pub barcode: String,
    pub stock_code: Option<String>,
    pub name: String,
    pub price: f64,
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
/// None / 0 = otomatik tespit
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnMapping {
    /// Veri başlama satırı (1 tabanlı). 0 = otomatik tara.
    /// Bu satırdan itibaren ürün satırları okunur.
    /// Sütun otomatik tespiti için bir önceki satır başlık kabul edilir.
    #[serde(alias = "header_row")]
    pub start_row: u32,
    /// Barkod sütunu (1 tabanlı). 0 = otomatik
    pub barcode_col: u32,
    /// Stok kodu sütunu (1 tabanlı). 0 = otomatik
    pub stock_col: u32,
    /// Ürün adı sütunu (1 tabanlı). 0 = otomatik
    pub name_col: u32,
    /// Fiyat sütunu (1 tabanlı). 0 = otomatik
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
    /// Etiket üzerindeki iş yeri / marka adı
    pub shop_name: String,
    /// Son yüklenen Excel dosya yolu (Yenile için)
    #[serde(default)]
    pub last_excel_path: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            columns: ColumnMapping::default(),
            shop_name: "Kuruyemiş Atölyesi".to_string(),
            last_excel_path: String::new(),
        }
    }
}

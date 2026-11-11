use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Product {
    pub barcode: String,
    pub stock_code: Option<String>,
    pub name: String,
    pub price: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChangeItem {
    pub barcode: String,
    pub stock_code: Option<String>,
    pub name: String,
    pub old_price: Option<f64>,
    pub new_price: f64,
    pub status: String, // "Zamlı", "İndirim", "Yeni Ürün"
    pub selected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportResult {
    pub imported: usize,
    pub updated: usize,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompareResult {
    pub items: Vec<ChangeItem>,
    pub total_changed: usize,
    pub total_new: usize,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrintResult {
    pub success: bool,
    pub message: String,
    pub printed_count: usize,
}

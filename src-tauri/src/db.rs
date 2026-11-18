use crate::models::{
    AppSettings, CountLine, CountReport, CountSession, LowStockItem, Product, StockSummary,
};
use once_cell::sync::Lazy;
use rusqlite::{params, Connection, OptionalExtension, Result as SqliteResult};
use std::path::PathBuf;
use std::sync::Mutex;

static DB_PATH: Lazy<PathBuf> = Lazy::new(|| {
    let mut path = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
    path.push("EtiketAsistan");
    std::fs::create_dir_all(&path).ok();
    path.push("etiketasistan.db");
    path
});

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    pub fn new() -> SqliteResult<Self> {
        let conn = Connection::open(&*DB_PATH)?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA synchronous=NORMAL;
             CREATE TABLE IF NOT EXISTS products (
                barcode TEXT PRIMARY KEY NOT NULL,
                stock_code TEXT,
                name TEXT NOT NULL,
                price REAL NOT NULL,
                unit TEXT NOT NULL DEFAULT 'adet',
                stock_qty REAL NOT NULL DEFAULT 0,
                critical_stock REAL NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                last_counted_at TEXT,
                last_counted_by TEXT
             );
             CREATE INDEX IF NOT EXISTS idx_stock_code ON products(stock_code);
             CREATE INDEX IF NOT EXISTS idx_name ON products(name);
             CREATE INDEX IF NOT EXISTS idx_stock_qty ON products(stock_qty);

             CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY NOT NULL,
                value TEXT NOT NULL
             );

             CREATE TABLE IF NOT EXISTS stock_counts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                started_at TEXT NOT NULL DEFAULT (datetime('now')),
                finished_at TEXT,
                counted_by TEXT NOT NULL DEFAULT '',
                notes TEXT,
                status TEXT NOT NULL DEFAULT 'open'
             );

             CREATE TABLE IF NOT EXISTS stock_count_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                count_id INTEGER NOT NULL,
                barcode TEXT NOT NULL,
                system_qty REAL NOT NULL,
                counted_qty REAL NOT NULL DEFAULT 0,
                UNIQUE(count_id, barcode),
                FOREIGN KEY(count_id) REFERENCES stock_counts(id) ON DELETE CASCADE
             );
             CREATE INDEX IF NOT EXISTS idx_count_items_count ON stock_count_items(count_id);
             CREATE INDEX IF NOT EXISTS idx_count_items_barcode ON stock_count_items(barcode);",
        )?;

        // Mevcut eski şemadan soft migration (her ALTER ayrı; kolon varsa hata yutulur)
        for sql in [
            "ALTER TABLE products ADD COLUMN unit TEXT NOT NULL DEFAULT 'adet'",
            "ALTER TABLE products ADD COLUMN stock_qty REAL NOT NULL DEFAULT 0",
            "ALTER TABLE products ADD COLUMN critical_stock REAL NOT NULL DEFAULT 0",
            "ALTER TABLE products ADD COLUMN last_counted_at TEXT",
            "ALTER TABLE products ADD COLUMN last_counted_by TEXT",
        ] {
            let _ = conn.execute(sql, []);
        }

        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn map_product(row: &rusqlite::Row) -> SqliteResult<Product> {
        Ok(Product {
            barcode: row.get(0)?,
            stock_code: row.get(1)?,
            name: row.get(2)?,
            price: row.get(3)?,
            unit: row.get::<_, Option<String>>(4)?.unwrap_or_else(|| "adet".into()),
            stock_qty: row.get::<_, Option<f64>>(5)?.unwrap_or(0.0),
            critical_stock: row.get::<_, Option<f64>>(6)?.unwrap_or(0.0),
            updated_at: row.get(7)?,
            last_counted_at: row.get(8)?,
            last_counted_by: row.get(9)?,
        })
    }

    // ── Products ─────────────────────────────────────────────

    pub fn upsert_products(&self, products: &[Product]) -> SqliteResult<(usize, usize)> {
        let conn = self.conn.lock().unwrap();
        let mut inserted = 0usize;
        let mut updated = 0usize;

        let tx = conn.unchecked_transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO products (barcode, stock_code, name, price, unit, stock_qty, critical_stock, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, datetime('now'))
                 ON CONFLICT(barcode) DO UPDATE SET
                    stock_code = excluded.stock_code,
                    name = excluded.name,
                    price = excluded.price,
                    unit = COALESCE(excluded.unit, products.unit),
                    updated_at = datetime('now')",
            )?;

            for p in products {
                if p.barcode.trim().is_empty() && p.name.trim().is_empty() {
                    continue;
                }
                let key = if !p.barcode.trim().is_empty() {
                    p.barcode.trim().to_string()
                } else {
                    format!("NAME:{}", p.name.trim())
                };

                let exists: bool = tx
                    .query_row(
                        "SELECT 1 FROM products WHERE barcode = ?1",
                        params![key],
                        |_| Ok(true),
                    )
                    .unwrap_or(false);

                stmt.execute(params![
                    key,
                    p.stock_code.as_deref().map(|s| s.trim()),
                    p.name.trim(),
                    p.price,
                    if p.unit.trim().is_empty() {
                        "adet"
                    } else {
                        p.unit.trim()
                    },
                    p.stock_qty,
                    p.critical_stock,
                ])?;

                if exists {
                    updated += 1;
                } else {
                    inserted += 1;
                }
            }
        }
        tx.commit()?;
        Ok((inserted, updated))
    }

    pub fn upsert_product(&self, p: &Product) -> SqliteResult<()> {
        let conn = self.conn.lock().unwrap();
        let key = p.barcode.trim();
        if key.is_empty() {
            return Err(rusqlite::Error::ToSqlConversionFailure(
                Box::new(std::io::Error::new(std::io::ErrorKind::InvalidInput, "barkod boş olamaz")),
            ));
        }
        conn.execute(
            "INSERT INTO products (barcode, stock_code, name, price, unit, stock_qty, critical_stock, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, datetime('now'))
             ON CONFLICT(barcode) DO UPDATE SET
                stock_code = excluded.stock_code,
                name = excluded.name,
                price = excluded.price,
                unit = excluded.unit,
                stock_qty = excluded.stock_qty,
                critical_stock = excluded.critical_stock,
                updated_at = datetime('now')",
            params![
                key,
                p.stock_code.as_deref().map(|s| s.trim()),
                p.name.trim(),
                p.price,
                if p.unit.trim().is_empty() {
                    "adet"
                } else {
                    p.unit.trim()
                },
                p.stock_qty,
                p.critical_stock,
            ],
        )?;
        Ok(())
    }

    pub fn get_product(&self, barcode: &str) -> SqliteResult<Option<Product>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT barcode, stock_code, name, price, unit, stock_qty, critical_stock,
                    updated_at, last_counted_at, last_counted_by
             FROM products WHERE barcode = ?1",
        )?;
        let mut rows = stmt.query(params![barcode.trim()])?;
        if let Some(row) = rows.next()? {
            Ok(Some(Self::map_product(row)?))
        } else {
            Ok(None)
        }
    }

    pub fn list_products(&self, search: Option<&str>, limit: i64) -> SqliteResult<Vec<Product>> {
        let conn = self.conn.lock().unwrap();
        let mut list = Vec::new();
        if let Some(q) = search {
            let like = format!("%{}%", q.trim());
            let mut stmt = conn.prepare(
                "SELECT barcode, stock_code, name, price, unit, stock_qty, critical_stock,
                        updated_at, last_counted_at, last_counted_by
                 FROM products
                 WHERE name LIKE ?1 OR barcode LIKE ?1 OR IFNULL(stock_code,'') LIKE ?1
                 ORDER BY name
                 LIMIT ?2",
            )?;
            let rows = stmt.query_map(params![like, limit], |row| Self::map_product(row))?;
            for r in rows {
                list.push(r?);
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT barcode, stock_code, name, price, unit, stock_qty, critical_stock,
                        updated_at, last_counted_at, last_counted_by
                 FROM products
                 ORDER BY name
                 LIMIT ?1",
            )?;
            let rows = stmt.query_map(params![limit], |row| Self::map_product(row))?;
            for r in rows {
                list.push(r?);
            }
        }
        Ok(list)
    }

    pub fn delete_product(&self, barcode: &str) -> SqliteResult<bool> {
        let conn = self.conn.lock().unwrap();
        let n = conn.execute("DELETE FROM products WHERE barcode = ?1", params![barcode.trim()])?;
        Ok(n > 0)
    }

    pub fn count(&self) -> SqliteResult<usize> {
        let conn = self.conn.lock().unwrap();
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM products", [], |r| r.get(0))?;
        Ok(count as usize)
    }

    pub fn clear_all(&self) -> SqliteResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM products", [])?;
        Ok(())
    }

    pub fn get_low_stock(&self) -> SqliteResult<Vec<LowStockItem>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT barcode, name, stock_qty, critical_stock, unit
             FROM products
             WHERE critical_stock > 0 AND stock_qty <= critical_stock
             ORDER BY (stock_qty - critical_stock) ASC, name",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(LowStockItem {
                barcode: row.get(0)?,
                name: row.get(1)?,
                stock_qty: row.get(2)?,
                critical_stock: row.get(3)?,
                unit: row.get(4)?,
            })
        })?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r?);
        }
        Ok(list)
    }

    pub fn stock_summary(&self) -> SqliteResult<StockSummary> {
        let conn = self.conn.lock().unwrap();
        let total: i64 = conn.query_row("SELECT COUNT(*) FROM products", [], |r| r.get(0))?;
        let low: i64 = conn.query_row(
            "SELECT COUNT(*) FROM products WHERE critical_stock > 0 AND stock_qty <= critical_stock",
            [],
            |r| r.get(0),
        )?;
        let zero: i64 = conn.query_row(
            "SELECT COUNT(*) FROM products WHERE stock_qty <= 0",
            [],
            |r| r.get(0),
        )?;
        let last: Option<String> = conn
            .query_row(
                "SELECT MAX(finished_at) FROM stock_counts WHERE status = 'finished'",
                [],
                |r| r.get::<_, Option<String>>(0),
            )
            .unwrap_or(None);
        Ok(StockSummary {
            total_products: total as usize,
            low_stock_count: low as usize,
            zero_stock_count: zero as usize,
            last_count_date: last,
        })
    }

    // ── Stock Count ──────────────────────────────────────────

    pub fn start_count(&self, counted_by: &str, notes: Option<&str>) -> SqliteResult<i64> {
        let conn = self.conn.lock().unwrap();
        // Açık sayım varsa onu döndür
        if let Ok(id) = conn.query_row(
            "SELECT id FROM stock_counts WHERE status = 'open' ORDER BY id DESC LIMIT 1",
            [],
            |r| r.get::<_, i64>(0),
        ) {
            return Ok(id);
        }
        conn.execute(
            "INSERT INTO stock_counts (counted_by, notes, status) VALUES (?1, ?2, 'open')",
            params![counted_by.trim(), notes],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn get_open_count(&self) -> SqliteResult<Option<CountSession>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, started_at, finished_at, counted_by, notes, status
             FROM stock_counts WHERE status = 'open' ORDER BY id DESC LIMIT 1",
        )?;
        let mut rows = stmt.query([])?;
        if let Some(row) = rows.next()? {
            Ok(Some(CountSession {
                id: row.get(0)?,
                started_at: row.get(1)?,
                finished_at: row.get(2)?,
                counted_by: row.get(3)?,
                notes: row.get(4)?,
                status: row.get(5)?,
            }))
        } else {
            Ok(None)
        }
    }

    /// Barkod okutma: ürünü bul, sayım satırına +qty ekle (yoksa oluştur)
    pub fn scan_to_count(
        &self,
        count_id: i64,
        barcode: &str,
        add_qty: f64,
    ) -> SqliteResult<(bool, Option<Product>, f64)> {
        let barcode = barcode.trim();
        let product = {
            let conn = self.conn.lock().unwrap();
            let mut stmt = conn.prepare(
                "SELECT barcode, stock_code, name, price, unit, stock_qty, critical_stock,
                        updated_at, last_counted_at, last_counted_by
                 FROM products WHERE barcode = ?1",
            )?;
            let mut rows = stmt.query(params![barcode])?;
            if let Some(row) = rows.next()? {
                Some(Self::map_product(row)?)
            } else {
                None
            }
        };

        if product.is_none() {
            return Ok((false, None, 0.0));
        }
        let p = product.unwrap();
        let system_qty = p.stock_qty;

        let conn = self.conn.lock().unwrap();
        // Mevcut satır var mı?
        let current: Option<f64> = conn
            .query_row(
                "SELECT counted_qty FROM stock_count_items WHERE count_id = ?1 AND barcode = ?2",
                params![count_id, barcode],
                |r| r.get(0),
            )
            .optional()?;

        let new_qty = match current {
            Some(q) => {
                let n = q + add_qty;
                conn.execute(
                    "UPDATE stock_count_items SET counted_qty = ?1 WHERE count_id = ?2 AND barcode = ?3",
                    params![n, count_id, barcode],
                )?;
                n
            }
            None => {
                conn.execute(
                    "INSERT INTO stock_count_items (count_id, barcode, system_qty, counted_qty)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![count_id, barcode, system_qty, add_qty],
                )?;
                add_qty
            }
        };

        Ok((true, Some(p), new_qty))
    }

    pub fn set_count_qty(
        &self,
        count_id: i64,
        barcode: &str,
        qty: f64,
    ) -> SqliteResult<()> {
        let barcode = barcode.trim();
        let conn = self.conn.lock().unwrap();
        let system_qty: f64 = conn
            .query_row(
                "SELECT stock_qty FROM products WHERE barcode = ?1",
                params![barcode],
                |r| r.get(0),
            )
            .unwrap_or(0.0);

        conn.execute(
            "INSERT INTO stock_count_items (count_id, barcode, system_qty, counted_qty)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(count_id, barcode) DO UPDATE SET counted_qty = excluded.counted_qty",
            params![count_id, barcode, system_qty, qty],
        )?;
        Ok(())
    }

    pub fn finish_count(&self, count_id: i64) -> SqliteResult<CountReport> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE stock_counts SET finished_at = datetime('now'), status = 'finished' WHERE id = ?1",
            params![count_id],
        )?;

        let session = {
            let mut stmt = conn.prepare(
                "SELECT id, started_at, finished_at, counted_by, notes, status
                 FROM stock_counts WHERE id = ?1",
            )?;
            let mut rows = stmt.query(params![count_id])?;
            let row = rows.next()?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
            CountSession {
                id: row.get(0)?,
                started_at: row.get(1)?,
                finished_at: row.get(2)?,
                counted_by: row.get(3)?,
                notes: row.get(4)?,
                status: row.get(5)?,
            }
        };

        let mut lines = Vec::new();
        let mut total_system = 0.0;
        let mut total_counted = 0.0;
        let mut missing = 0usize;
        let mut excess = 0usize;
        let mut matches = 0usize;

        {
            let mut stmt = conn.prepare(
                "SELECT i.barcode, p.name, p.unit, i.system_qty, i.counted_qty
                 FROM stock_count_items i
                 LEFT JOIN products p ON p.barcode = i.barcode
                 WHERE i.count_id = ?1
                 ORDER BY p.name",
            )?;
            let rows = stmt.query_map(params![count_id], |row| {
                let system_qty: f64 = row.get(3)?;
                let counted_qty: f64 = row.get(4)?;
                Ok(CountLine {
                    barcode: row.get(0)?,
                    name: row.get::<_, Option<String>>(1)?.unwrap_or_else(|| "?".into()),
                    unit: row.get::<_, Option<String>>(2)?.unwrap_or_else(|| "adet".into()),
                    system_qty,
                    counted_qty,
                    difference: counted_qty - system_qty,
                })
            })?;
            for r in rows {
                let line = r?;
                total_system += line.system_qty;
                total_counted += line.counted_qty;
                if (line.difference).abs() < 0.0001 {
                    matches += 1;
                } else if line.difference < 0.0 {
                    missing += 1;
                } else {
                    excess += 1;
                }
                lines.push(line);
            }
        }

        Ok(CountReport {
            session,
            lines,
            total_system,
            total_counted,
            missing_count: missing,
            excess_count: excess,
            match_count: matches,
        })
    }

    pub fn get_count_report(&self, count_id: i64) -> SqliteResult<CountReport> {
        let conn = self.conn.lock().unwrap();
        let session = {
            let mut stmt = conn.prepare(
                "SELECT id, started_at, finished_at, counted_by, notes, status
                 FROM stock_counts WHERE id = ?1",
            )?;
            let mut rows = stmt.query(params![count_id])?;
            let row = rows.next()?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
            CountSession {
                id: row.get(0)?,
                started_at: row.get(1)?,
                finished_at: row.get(2)?,
                counted_by: row.get(3)?,
                notes: row.get(4)?,
                status: row.get(5)?,
            }
        };

        let mut lines = Vec::new();
        let mut total_system = 0.0;
        let mut total_counted = 0.0;
        let mut missing = 0usize;
        let mut excess = 0usize;
        let mut matches = 0usize;

        {
            let mut stmt = conn.prepare(
                "SELECT i.barcode, p.name, p.unit, i.system_qty, i.counted_qty
                 FROM stock_count_items i
                 LEFT JOIN products p ON p.barcode = i.barcode
                 WHERE i.count_id = ?1
                 ORDER BY p.name",
            )?;
            let rows = stmt.query_map(params![count_id], |row| {
                let system_qty: f64 = row.get(3)?;
                let counted_qty: f64 = row.get(4)?;
                Ok(CountLine {
                    barcode: row.get(0)?,
                    name: row.get::<_, Option<String>>(1)?.unwrap_or_else(|| "?".into()),
                    unit: row.get::<_, Option<String>>(2)?.unwrap_or_else(|| "adet".into()),
                    system_qty,
                    counted_qty,
                    difference: counted_qty - system_qty,
                })
            })?;
            for r in rows {
                let line = r?;
                total_system += line.system_qty;
                total_counted += line.counted_qty;
                if (line.difference).abs() < 0.0001 {
                    matches += 1;
                } else if line.difference < 0.0 {
                    missing += 1;
                } else {
                    excess += 1;
                }
                lines.push(line);
            }
        }

        Ok(CountReport {
            session,
            lines,
            total_system,
            total_counted,
            missing_count: missing,
            excess_count: excess,
            match_count: matches,
        })
    }

    /// Sayım sonuçlarını stoklara uygula + last_counted güncelle
    pub fn apply_count(&self, count_id: i64, counted_by: &str) -> SqliteResult<usize> {
        let conn = self.conn.lock().unwrap();
        let tx = conn.unchecked_transaction()?;
        let mut updated = 0usize;

        {
            let mut stmt = tx.prepare(
                "SELECT barcode, counted_qty FROM stock_count_items WHERE count_id = ?1",
            )?;
            let rows: Vec<(String, f64)> = stmt
                .query_map(params![count_id], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, f64>(1)?))
                })?
                .filter_map(|r| r.ok())
                .collect();

            for (barcode, qty) in rows {
                let n = tx.execute(
                    "UPDATE products SET stock_qty = ?1, last_counted_at = datetime('now'),
                     last_counted_by = ?2, updated_at = datetime('now')
                     WHERE barcode = ?3",
                    params![qty, counted_by.trim(), barcode],
                )?;
                updated += n;
            }
        }
        tx.commit()?;
        Ok(updated)
    }

    pub fn list_recent_counts(&self, limit: i64) -> SqliteResult<Vec<CountSession>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, started_at, finished_at, counted_by, notes, status
             FROM stock_counts ORDER BY id DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit], |row| {
            Ok(CountSession {
                id: row.get(0)?,
                started_at: row.get(1)?,
                finished_at: row.get(2)?,
                counted_by: row.get(3)?,
                notes: row.get(4)?,
                status: row.get(5)?,
            })
        })?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r?);
        }
        Ok(list)
    }

    // ── Settings ─────────────────────────────────────────────

    fn get_setting(&self, key: &str) -> SqliteResult<Option<String>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT value FROM settings WHERE key = ?1")?;
        let mut rows = stmt.query(params![key])?;
        if let Some(row) = rows.next()? {
            Ok(Some(row.get(0)?))
        } else {
            Ok(None)
        }
    }

    fn set_setting(&self, key: &str, value: &str) -> SqliteResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn get_app_settings(&self) -> Result<AppSettings, String> {
        let raw = self.get_setting("app_settings").map_err(|e| e.to_string())?;
        match raw {
            Some(json) => Ok(serde_json::from_str(&json).unwrap_or_default()),
            None => Ok(AppSettings::default()),
        }
    }

    pub fn save_app_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let json = serde_json::to_string(settings).map_err(|e| e.to_string())?;
        self.set_setting("app_settings", &json).map_err(|e| e.to_string())
    }
}

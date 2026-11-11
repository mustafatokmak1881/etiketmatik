use crate::models::Product;
use once_cell::sync::Lazy;
use rusqlite::{params, Connection, Result as SqliteResult};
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
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
             );
             CREATE INDEX IF NOT EXISTS idx_stock_code ON products(stock_code);
             CREATE INDEX IF NOT EXISTS idx_name ON products(name);",
        )?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn upsert_products(&self, products: &[Product]) -> SqliteResult<(usize, usize)> {
        let conn = self.conn.lock().unwrap();
        let mut inserted = 0usize;
        let mut updated = 0usize;

        let tx = conn.unchecked_transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO products (barcode, stock_code, name, price, updated_at)
                 VALUES (?1, ?2, ?3, ?4, datetime('now'))
                 ON CONFLICT(barcode) DO UPDATE SET
                    stock_code = excluded.stock_code,
                    name = excluded.name,
                    price = excluded.price,
                    updated_at = datetime('now')",
            )?;

            for p in products {
                if p.barcode.trim().is_empty() {
                    continue;
                }
                let exists: bool = tx
                    .query_row(
                        "SELECT 1 FROM products WHERE barcode = ?1",
                        params![p.barcode.trim()],
                        |_| Ok(true),
                    )
                    .unwrap_or(false);

                stmt.execute(params![
                    p.barcode.trim(),
                    p.stock_code.as_deref().map(|s| s.trim()),
                    p.name.trim(),
                    p.price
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

    pub fn get_all_products(&self) -> SqliteResult<Vec<Product>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT barcode, stock_code, name, price FROM products ORDER BY name",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(Product {
                barcode: row.get(0)?,
                stock_code: row.get(1)?,
                name: row.get(2)?,
                price: row.get(3)?,
            })
        })?;
        let mut products = Vec::new();
        for r in rows {
            products.push(r?);
        }
        Ok(products)
    }

    pub fn get_by_barcode(&self, barcode: &str) -> SqliteResult<Option<Product>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT barcode, stock_code, name, price FROM products WHERE barcode = ?1",
        )?;
        let mut rows = stmt.query(params![barcode])?;
        if let Some(row) = rows.next()? {
            Ok(Some(Product {
                barcode: row.get(0)?,
                stock_code: row.get(1)?,
                name: row.get(2)?,
                price: row.get(3)?,
            }))
        } else {
            Ok(None)
        }
    }

    pub fn get_by_stock_code(&self, stock_code: &str) -> SqliteResult<Option<Product>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT barcode, stock_code, name, price FROM products WHERE stock_code = ?1 LIMIT 1",
        )?;
        let mut rows = stmt.query(params![stock_code])?;
        if let Some(row) = rows.next()? {
            Ok(Some(Product {
                barcode: row.get(0)?,
                stock_code: row.get(1)?,
                name: row.get(2)?,
                price: row.get(3)?,
            }))
        } else {
            Ok(None)
        }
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
}

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { emit, listen } from "@tauri-apps/api/event";
import { QRCode } from "./qrcode.js";
import { Barcode } from "./barcode.js";

/* ── Types ─────────────────────────────────────────────────── */

interface LabelItem {
  barcode: string;
  stock_code: string | null;
  name: string;
  price: number;
  selected: boolean;
}

interface LoadResult {
  items: LabelItem[];
  message: string;
}

interface ColumnMapping {
  start_row: number;
  barcode_col: number;
  stock_col: number;
  name_col: number;
  price_col: number;
}

interface AppSettings {
  columns: ColumnMapping;
  shop_name: string;
  last_excel_path: string;
  telegram_bot_token: string;
  telegram_chat_id: string;
  whatsapp_number: string;
}

interface Product {
  barcode: string;
  stock_code: string | null;
  name: string;
  price: number;
  unit: string;
  stock_qty: number;
  critical_stock: number;
  updated_at?: string | null;
  last_counted_at?: string | null;
  last_counted_by?: string | null;
}

interface CountSession {
  id: number;
  started_at: string;
  finished_at: string | null;
  counted_by: string;
  notes: string | null;
  status: string;
}

interface CountLine {
  barcode: string;
  name: string;
  unit: string;
  system_qty: number;
  counted_qty: number;
  difference: number;
}

interface CountReport {
  session: CountSession;
  lines: CountLine[];
  total_system: number;
  total_counted: number;
  missing_count: number;
  excess_count: number;
  match_count: number;
}

interface ScanResult {
  found: boolean;
  product: Product | null;
  counted_qty: number;
  message: string;
}

interface StockSummary {
  total_products: number;
  low_stock_count: number;
  zero_stock_count: number;
  last_count_date: string | null;
}

interface LowStockItem {
  barcode: string;
  name: string;
  stock_qty: number;
  critical_stock: number;
  unit: string;
}

type Tab = "products" | "labels" | "count" | "reports" | "settings";

const defaultSettings: AppSettings = {
  columns: {
    start_row: 0,
    barcode_col: 0,
    stock_col: 0,
    name_col: 0,
    price_col: 0,
  },
  shop_name: "Kuruyemiş Atölyesi",
  last_excel_path: "",
  telegram_bot_token: "",
  telegram_chat_id: "",
  whatsapp_number: "",
};

const emptyProduct = (): Product => ({
  barcode: "",
  stock_code: null,
  name: "",
  price: 0,
  unit: "adet",
  stock_qty: 0,
  critical_stock: 0,
});

/** 85.00 → "85" · 85.50 → "85,50" */
function formatPrice(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toFixed(2).replace(".", ",");
}

function formatQty(v: number): string {
  if (Number.isInteger(v)) return String(v);
  return v.toFixed(3).replace(/\.?0+$/, "").replace(".", ",");
}

/* QR bileşeni – tamamen offline */
function LabelQR({ value }: { value: string }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !value.trim()) return;
    el.innerHTML = "";
    try {
      const svg = QRCode({
        msg: value.trim(),
        dim: 90,
        pad: 2,
        ecl: "M",
        pal: ["#000000", "#ffffff"],
      });
      svg.setAttribute("class", "label-qr-svg");
      svg.setAttribute("width", "52");
      svg.setAttribute("height", "52");
      el.appendChild(svg);
    } catch (e) {
      console.warn("QR oluşturulamadı:", e);
      el.textContent = "QR?";
    }
  }, [value]);

  if (!value.trim()) return null;
  return <div ref={containerRef} className="label-qr-wrap-inner" />;
}

/* Code 128 barkod bileşeni – tamamen offline, tarayıcı okuyabilir */
function LabelBarcode({ value }: { value: string }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !value.trim()) return;
    el.innerHTML = "";
    try {
      const svg = Barcode({
        msg: value.trim(),
        height: 36,
        moduleWidth: 1.35,
        fg: "#000000",
        bg: "#ffffff",
      });
      if (svg) {
        svg.setAttribute("class", "label-barcode-svg");
        el.appendChild(svg);
      }
    } catch (e) {
      console.warn("Barkod oluşturulamadı:", e);
      el.textContent = "|||";
    }
  }, [value]);

  if (!value.trim()) return null;
  return <div ref={containerRef} className="label-barcode-wrap" />;
}

/* ============================================================
   PRINT WINDOW – butik etiket
   ============================================================ */
// Aynı print webview ömrü boyunca sadece bir kez yazdır (StrictMode çift mount dahil)
let printWindowDidPrint = false;

function PrintWindow() {
  const [items, setItems] = useState<LabelItem[]>([]);
  const [shopName, setShopName] = useState("Kuruyemiş Atölyesi");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let unlistenFn: (() => void) | null = null;

    (async () => {
      // Önce dinleyiciyi kur, sonra ready gönder (yarış önlenir)
      unlistenFn = await listen<{ items: LabelItem[]; shopName: string }>(
        "print-data",
        (event) => {
          if (cancelled) return;
          setItems(event.payload.items);
          setShopName(event.payload.shopName || "Kuruyemiş Atölyesi");
          setReady(true);
          // Aynı pencere ömründe sadece bir kez window.print()
          if (!printWindowDidPrint) {
            printWindowDidPrint = true;
            setTimeout(() => {
              if (!cancelled) window.print();
            }, 400);
          }
        }
      );
      if (!cancelled) {
        await emit("print-window-ready", {});
      }
    })();

    return () => {
      cancelled = true;
      if (unlistenFn) unlistenFn();
    };
  }, []);

  if (!ready) {
    return (
      <div className="print-loading">
        <p>Etiketler hazırlanıyor…</p>
      </div>
    );
  }

  return (
    <div className="labels-sheet">
      {items.map((item, idx) => (
        <div key={`${item.barcode}-${idx}`} className="price-label">
          <div className="label-brand">{shopName}</div>
          <div className="label-name">{item.name}</div>
          <div className="label-divider" />
          <div className="label-price">
            <span className="price-amount">{formatPrice(item.price)}</span>
            <span className="price-currency">TL</span>
          </div>
          {item.barcode ? (
            <div className="label-barcode-area">
              <LabelBarcode value={item.barcode} />
              <div className="label-barcode-text">{item.barcode}</div>
            </div>
          ) : null}
          <div className="label-footer">
            <div className="label-meta">
              {item.stock_code ? (
                <div className="label-stock">{item.stock_code}</div>
              ) : (
                <div className="label-stock">&nbsp;</div>
              )}
            </div>
            {item.barcode ? (
              <div className="label-qr-wrap-inner">
                <LabelQR value={item.barcode} />
              </div>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ============================================================
   PRODUCT MODAL
   ============================================================ */
function ProductModal({
  product,
  onClose,
  onSave,
}: {
  product: Product | null;
  onClose: () => void;
  onSave: (p: Product) => Promise<void>;
}) {
  const [form, setForm] = useState<Product>(product ?? emptyProduct());
  const [saving, setSaving] = useState(false);
  const isNew = !product;

  const set = (k: keyof Product, v: string | number | null) =>
    setForm((prev) => ({ ...prev, [k]: v }));

  const handleSave = async () => {
    if (!form.barcode.trim() || !form.name.trim()) {
      alert("Barkod ve ürün adı zorunlu.");
      return;
    }
    setSaving(true);
    try {
      await onSave(form);
      onClose();
    } catch (e) {
      alert(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-md mx-4 p-5">
        <h2 className="text-lg font-semibold text-stone-800 mb-4">
          {isNew ? "Yeni Ürün" : "Ürün Düzenle"}
        </h2>
        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-stone-500 mb-1">
              Barkod *
            </label>
            <input
              className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm font-mono"
              value={form.barcode}
              onChange={(e) => set("barcode", e.target.value)}
              disabled={!isNew}
              placeholder="Barkod okutun veya yazın"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-stone-500 mb-1">
              Ürün Adı *
            </label>
            <input
              className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-stone-500 mb-1">
                Fiyat (TL)
              </label>
              <input
                type="number"
                step="0.01"
                className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
                value={form.price}
                onChange={(e) => set("price", parseFloat(e.target.value) || 0)}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-stone-500 mb-1">
                Birim
              </label>
              <select
                className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
                value={form.unit}
                onChange={(e) => set("unit", e.target.value)}
              >
                <option value="adet">adet</option>
                <option value="kg">kg</option>
                <option value="gr">gr</option>
                <option value="paket">paket</option>
                <option value="kutu">kutu</option>
                <option value="lt">lt</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-stone-500 mb-1">
                Stok Miktarı
              </label>
              <input
                type="number"
                step="0.001"
                className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
                value={form.stock_qty}
                onChange={(e) =>
                  set("stock_qty", parseFloat(e.target.value) || 0)
                }
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-stone-500 mb-1">
                Kritik Stok
              </label>
              <input
                type="number"
                step="0.001"
                className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
                value={form.critical_stock}
                onChange={(e) =>
                  set("critical_stock", parseFloat(e.target.value) || 0)
                }
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-stone-500 mb-1">
              Stok Kodu
            </label>
            <input
              className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
              value={form.stock_code ?? ""}
              onChange={(e) => set("stock_code", e.target.value || null)}
            />
          </div>
        </div>
        <div className="flex justify-end gap-2 mt-5">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm rounded-lg border border-stone-300 text-stone-600 hover:bg-stone-50"
          >
            İptal
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="px-4 py-2 text-sm rounded-lg bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50"
          >
            {saving ? "Kaydediliyor…" : "Kaydet"}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ============================================================
   MAIN WINDOW
   ============================================================ */
function MainWindow() {
  const [tab, setTab] = useState<Tab>("products");
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);
  const [status, setStatus] = useState("");
  const [lowStockCount, setLowStockCount] = useState(0);

  // Products
  const [products, setProducts] = useState<Product[]>([]);
  const [search, setSearch] = useState("");
  const [editProduct, setEditProduct] = useState<Product | null | undefined>(
    undefined
  ); // undefined=closed, null=new

  // Labels
  const [items, setItems] = useState<LabelItem[]>([]);
  const [loadingExcel, setLoadingExcel] = useState(false);

  // Count
  const [countSession, setCountSession] = useState<CountSession | null>(null);
  const [countBy, setCountBy] = useState("Esnaf");
  const [scanInput, setScanInput] = useState("");
  const [lastScan, setLastScan] = useState<ScanResult | null>(null);
  const [countReport, setCountReport] = useState<CountReport | null>(null);
  const [countLines, setCountLines] = useState<CountLine[]>([]);
  const scanRef = useRef<HTMLInputElement>(null);

  // Reports
  const [summary, setSummary] = useState<StockSummary | null>(null);
  const [lowStock, setLowStock] = useState<LowStockItem[]>([]);
  const [recentCounts, setRecentCounts] = useState<CountSession[]>([]);

  const refreshStats = useCallback(async () => {
    const s = await invoke<{
      product_count: number;
      low_stock_count: number;
    }>("get_db_stats");
    setLowStockCount(s.low_stock_count ?? 0);
  }, []);

  const loadProducts = useCallback(async (q?: string) => {
    const list = await invoke<Product[]>("list_products", {
      search: q || null,
      limit: 500,
    });
    setProducts(list);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const s = await invoke<AppSettings>("get_settings");
        setSettings({
          ...defaultSettings,
          ...s,
          columns: { ...defaultSettings.columns, ...(s?.columns || {}) },
        });
      } catch (e) {
        console.error("get_settings:", e);
        setStatus("Hata (ayarlar): " + String(e));
      }
      try {
        await refreshStats();
      } catch (e) {
        console.error("refreshStats:", e);
        setStatus("Hata (istatistik): " + String(e));
      }
      try {
        await loadProducts();
      } catch (e) {
        console.error("loadProducts:", e);
        setStatus("Hata (ürünler): " + String(e));
      }
      try {
        const openCount = await invoke<CountSession | null>("get_open_count");
        if (openCount) {
          setCountSession(openCount);
          const rep = await invoke<CountReport>("get_count_report", {
            countId: openCount.id,
          });
          setCountLines(rep.lines);
        }
      } catch (e) {
        console.error("open_count:", e);
      }
    })();
  }, [refreshStats, loadProducts]);

  // Keep scan input focused on count tab
  useEffect(() => {
    if (tab === "count" && countSession && !countReport) {
      const t = setTimeout(() => scanRef.current?.focus(), 100);
      return () => clearTimeout(t);
    }
  }, [tab, countSession, countReport, lastScan]);

  /* ── Product actions ─────────────────────────────────────── */

  const saveProduct = async (p: Product) => {
    await invoke("save_product", { product: p });
    setStatus("Ürün kaydedildi.");
    await loadProducts(search);
    await refreshStats();
  };

  const deleteProduct = async (barcode: string) => {
    if (!confirm("Bu ürünü silmek istediğinize emin misiniz?")) return;
    await invoke("delete_product", { barcode });
    setStatus("Ürün silindi.");
    await loadProducts(search);
    await refreshStats();
  };

  /* ── Label / Excel ───────────────────────────────────────── */

  const loadExcel = async () => {
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "Excel", extensions: ["xlsx", "xls", "csv"] }],
      });
      if (!selected || Array.isArray(selected)) {
        setStatus("Dosya seçilmedi.");
        return;
      }
      setLoadingExcel(true);
      setStatus("Excel okunuyor…");
      const safeSettings = {
        ...defaultSettings,
        ...settings,
        columns: { ...defaultSettings.columns, ...(settings.columns || {}) },
      };
      console.log("load_excel path:", selected, "settings:", safeSettings);
      const result = await invoke<LoadResult>("load_excel", {
        path: selected,
        settings: safeSettings,
      });
      setItems(result.items);
      setStatus(result.message);
      await loadProducts();
      await refreshStats();
    } catch (e) {
      console.error("load_excel error:", e);
      const msg = typeof e === "string" ? e : (e as any)?.message || String(e);
      setStatus("Hata: " + msg);
    } finally {
      setLoadingExcel(false);
    }
  };

  const toggleItem = (idx: number) => {
    setItems((prev) =>
      prev.map((it, i) => (i === idx ? { ...it, selected: !it.selected } : it))
    );
  };

  const selectAll = (val: boolean) => {
    setItems((prev) => prev.map((it) => ({ ...it, selected: val })));
  };

  const openPrintWindow = async () => {
    const selected = items.filter((i) => i.selected);
    if (selected.length === 0) {
      setStatus("Yazdırılacak ürün seçilmedi.");
      return;
    }
    try {
      const existing = await WebviewWindow.getByLabel("print");
      if (existing) await existing.close();
    } catch {
      /* ignore */
    }

    // Önceki dinleyici birikmesin diye her açılışta temiz dinleyici
    let readyUnlisten: (() => void) | null = null;
    const payload = {
      items: selected,
      shopName: settings.shop_name,
    };

    readyUnlisten = await listen("print-window-ready", async () => {
      // Her ready'de data gönder (StrictMode remount'u da yakalar).
      // PrintWindow tarafında printWindowDidPrint ile sadece 1 kez yazdırılır.
      await emit("print-data", payload);
    });

    const win = new WebviewWindow("print", {
      url: "index.html",
      title: "Etiket Önizleme",
      width: 420,
      height: 640,
    });

    const cleanup = () => {
      if (readyUnlisten) {
        readyUnlisten();
        readyUnlisten = null;
      }
    };

    win.once("tauri://error", (e) => {
      cleanup();
      setStatus("Yazdırma penceresi açılamadı: " + String(e));
    });
    // Pencere kapanınca dinleyiciyi kaldır (birikme olmasın)
    win.once("tauri://destroyed", () => cleanup());
    // Emniyet: 30 sn sonra da temizle
    setTimeout(cleanup, 30000);
  };

  const printRaw = async () => {
    try {
      const res = await invoke<{
        success: boolean;
        message: string;
        printed_count: number;
      }>("print_selected", { items });
      setStatus(res.message);
    } catch (e) {
      setStatus(String(e));
    }
  };

  /* ── Stock Count ─────────────────────────────────────────── */

  const startCount = async () => {
    try {
      const session = await invoke<CountSession>("start_stock_count", {
        countedBy: countBy || "Esnaf",
        notes: null,
      });
      setCountSession(session);
      setCountReport(null);
      setCountLines([]);
      setLastScan(null);
      setStatus(`Sayım #${session.id} başladı. Barkod okutabilirsiniz.`);
      setTimeout(() => scanRef.current?.focus(), 150);
    } catch (e) {
      setStatus(String(e));
    }
  };

  const handleScan = async (code: string) => {
    if (!countSession || !code.trim()) return;
    try {
      const res = await invoke<ScanResult>("scan_barcode", {
        countId: countSession.id,
        barcode: code.trim(),
        addQty: 1.0,
      });
      setLastScan(res);
      setScanInput("");
      // Refresh lines
      const rep = await invoke<CountReport>("get_count_report", {
        countId: countSession.id,
      });
      setCountLines(rep.lines);
      if (!res.found) {
        setStatus(res.message);
      }
    } catch (e) {
      setStatus(String(e));
    }
  };

  const onScanKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleScan(scanInput);
    }
  };

  const finishCount = async () => {
    if (!countSession) return;
    if (!confirm("Sayımı bitirmek istediğinize emin misiniz?")) return;
    try {
      const report = await invoke<CountReport>("finish_stock_count", {
        countId: countSession.id,
      });
      setCountReport(report);
      setCountLines(report.lines);
      setStatus(
        `Sayım bitti: ${report.match_count} eşleşen, ${report.missing_count} eksik, ${report.excess_count} fazla`
      );
    } catch (e) {
      setStatus(String(e));
    }
  };

  const applyCount = async () => {
    if (!countSession || !countReport) return;
    if (
      !confirm(
        "Sayılan miktarlar stoklara yazılacak. Devam etmek istiyor musunuz?"
      )
    )
      return;
    try {
      const msg = await invoke<string>("apply_count_to_stock", {
        countId: countSession.id,
        countedBy: countSession.counted_by || countBy,
      });
      setStatus(msg);
      setCountSession(null);
      setCountReport(null);
      setCountLines([]);
      await loadProducts(search);
      await refreshStats();
    } catch (e) {
      setStatus(String(e));
    }
  };

  /* ── Reports ─────────────────────────────────────────────── */

  const loadReports = async () => {
    try {
      const [sum, low, recent] = await Promise.all([
        invoke<StockSummary>("get_stock_summary"),
        invoke<LowStockItem[]>("get_low_stock"),
        invoke<CountSession[]>("list_recent_counts", { limit: 10 }),
      ]);
      setSummary(sum);
      setLowStock(low);
      setRecentCounts(recent);
    } catch (e) {
      setStatus(String(e));
    }
  };

  useEffect(() => {
    if (tab === "reports") loadReports();
  }, [tab]);

  /* ── Settings ────────────────────────────────────────────── */

  const saveSettings = async () => {
    try {
      await invoke("save_settings", { settings });
      setStatus("Ayarlar kaydedildi.");
    } catch (e) {
      setStatus(String(e));
    }
  };

  const selectedCount = items.filter((i) => i.selected).length;

  /* ── Render ──────────────────────────────────────────────── */

  return (
    <div className="min-h-screen bg-stone-100 text-stone-800 flex flex-col">
      {/* Header */}
      <header className="bg-white border-b border-stone-200 px-4 py-2.5 flex items-center gap-4 shrink-0">
        <div className="font-semibold text-amber-800 tracking-tight text-lg">
          EtiketAsistan
        </div>
        <nav className="flex gap-1 text-sm">
          {(
            [
              ["products", "Ürünler"],
              ["labels", "Etiket Bas"],
              ["count", "Stok Sayımı"],
              ["reports", "Raporlar"],
              ["settings", "Ayarlar"],
            ] as [Tab, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`px-3 py-1.5 rounded-lg transition ${
                tab === id
                  ? "bg-amber-100 text-amber-900 font-medium"
                  : "text-stone-600 hover:bg-stone-100"
              }`}
            >
              {label}
              {id === "reports" && lowStockCount > 0 && (
                <span className="ml-1.5 inline-flex items-center justify-center w-5 h-5 text-[10px] font-bold rounded-full bg-red-500 text-white">
                  {lowStockCount}
                </span>
              )}
            </button>
          ))}
        </nav>
        <div className={`ml-auto text-xs truncate max-w-md ${
          status.startsWith("Hata") || status.includes("error") || status.includes("Error") || status.includes("failed")
            ? "text-red-600 font-medium"
            : "text-stone-500"
        }`}>
          {status}
        </div>
      </header>

      <main className="flex-1 overflow-auto p-4">
        {/* ── ÜRÜNLER ─────────────────────────────────────── */}
        {tab === "products" && (
          <div className="space-y-3">
            <div className="flex gap-2 items-center">
              <input
                className="flex-1 border border-stone-300 rounded-lg px-3 py-2 text-sm"
                placeholder="Ürün ara (ad, barkod, stok kodu)…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") loadProducts(search);
                }}
              />
              <button
                onClick={() => loadProducts(search)}
                className="px-3 py-2 text-sm rounded-lg bg-stone-200 hover:bg-stone-300"
              >
                Ara
              </button>
              <button
                onClick={() => setEditProduct(null)}
                className="px-3 py-2 text-sm rounded-lg bg-amber-600 text-white hover:bg-amber-700"
              >
                + Yeni Ürün
              </button>
            </div>

            <div className="bg-white rounded-xl border border-stone-200 overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-stone-50 text-stone-500 text-xs uppercase">
                  <tr>
                    <th className="px-3 py-2 text-left">Ürün</th>
                    <th className="px-3 py-2 text-left">Barkod</th>
                    <th className="px-3 py-2 text-right">Fiyat</th>
                    <th className="px-3 py-2 text-right">Stok</th>
                    <th className="px-3 py-2 text-right">Kritik</th>
                    <th className="px-3 py-2 text-left">Birim</th>
                    <th className="px-3 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {products.map((p) => {
                    const isLow =
                      p.critical_stock > 0 && p.stock_qty <= p.critical_stock;
                    return (
                      <tr
                        key={p.barcode}
                        className={`border-t border-stone-100 hover:bg-stone-50 ${
                          isLow ? "bg-red-50/60" : ""
                        }`}
                      >
                        <td className="px-3 py-2 font-medium max-w-[200px] truncate">
                          {p.name}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs text-stone-600">
                          {p.barcode}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatPrice(p.price)} ₺
                        </td>
                        <td
                          className={`px-3 py-2 text-right tabular-nums font-medium ${
                            isLow ? "text-red-600" : ""
                          }`}
                        >
                          {formatQty(p.stock_qty)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-stone-500">
                          {p.critical_stock > 0
                            ? formatQty(p.critical_stock)
                            : "—"}
                        </td>
                        <td className="px-3 py-2 text-stone-500">{p.unit}</td>
                        <td className="px-3 py-2 text-right space-x-1">
                          <button
                            onClick={() => setEditProduct(p)}
                            className="text-xs text-amber-700 hover:underline"
                          >
                            Düzenle
                          </button>
                          <button
                            onClick={() => deleteProduct(p.barcode)}
                            className="text-xs text-red-600 hover:underline"
                          >
                            Sil
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {products.length === 0 && (
                    <tr>
                      <td
                        colSpan={7}
                        className="px-3 py-8 text-center text-stone-400"
                      >
                        Ürün yok. Excel yükleyin veya manuel ekleyin.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ── ETİKET BAS ──────────────────────────────────── */}
        {tab === "labels" && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2 items-center">
              <button
                onClick={loadExcel}
                disabled={loadingExcel}
                className="px-4 py-2 text-sm rounded-lg bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {loadingExcel ? "Yükleniyor…" : "Excel Yükle"}
              </button>
              <button
                onClick={openPrintWindow}
                disabled={selectedCount === 0}
                className="px-4 py-2 text-sm rounded-lg bg-stone-800 text-white hover:bg-stone-900 disabled:opacity-40"
              >
                Etiket Önizle / Yazdır ({selectedCount})
              </button>
              <button
                onClick={printRaw}
                disabled={selectedCount === 0}
                className="px-3 py-2 text-sm rounded-lg border border-stone-300 text-stone-600 hover:bg-stone-50 disabled:opacity-40"
              >
                Star TSP100 Ham Yazdır
              </button>
              <div className="ml-auto flex gap-2 text-xs">
                <button
                  onClick={() => selectAll(true)}
                  className="text-amber-700 hover:underline"
                >
                  Tümünü seç
                </button>
                <button
                  onClick={() => selectAll(false)}
                  className="text-stone-500 hover:underline"
                >
                  Seçimi kaldır
                </button>
              </div>
            </div>

            {items.length > 0 && (
              <div className="bg-white rounded-xl border border-stone-200 overflow-hidden">
                <div className="overflow-auto max-h-[calc(100vh-220px)]">
                  <table className="w-full text-sm">
                    <thead className="bg-stone-50 text-stone-500 text-xs uppercase sticky top-0">
                      <tr>
                        <th className="px-3 py-2 w-10">
                          <input
                            type="checkbox"
                            checked={
                              items.length > 0 &&
                              items.every((i) => i.selected)
                            }
                            onChange={(e) => selectAll(e.target.checked)}
                            className="rounded"
                          />
                        </th>
                        <th className="px-3 py-2 text-left">Ürün Adı</th>
                        <th className="px-3 py-2 text-left">Barkod</th>
                        <th className="px-3 py-2 text-left">Stok Kodu</th>
                        <th className="px-3 py-2 text-right">Fiyat (TL)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((item, idx) => (
                        <tr
                          key={`${item.barcode}-${idx}`}
                          className="border-t border-stone-100 hover:bg-stone-50/80"
                        >
                          <td className="px-3 py-2">
                            <input
                              type="checkbox"
                              checked={item.selected}
                              onChange={() => toggleItem(idx)}
                              className="rounded"
                            />
                          </td>
                          <td className="px-3 py-2 font-medium max-w-xs truncate">
                            {item.name}
                          </td>
                          <td className="px-3 py-2 font-mono text-xs text-stone-600">
                            {item.barcode || "—"}
                          </td>
                          <td className="px-3 py-2 text-xs text-stone-600">
                            {item.stock_code || "—"}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums font-medium">
                            {formatPrice(item.price)} TL
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="px-3 py-2 bg-stone-50 border-t border-stone-200 text-xs text-stone-500">
                  Toplam {items.length} satır · {selectedCount} seçili
                </div>
              </div>
            )}

            {items.length === 0 && (
              <div className="bg-white rounded-xl border border-dashed border-stone-300 p-12 text-center text-stone-400">
                Excel dosyası yükleyerek etiket listesi oluşturun.
              </div>
            )}
          </div>
        )}

        {/* ── STOK SAYIMI ─────────────────────────────────── */}
        {tab === "count" && (
          <div className="space-y-4 max-w-3xl">
            {!countSession && !countReport && (
              <div className="bg-white rounded-xl border border-stone-200 p-6 space-y-4">
                <h2 className="text-lg font-semibold">Yeni Stok Sayımı</h2>
                <p className="text-sm text-stone-500">
                  USB barkod okuyucunuz klavye gibi çalışır. Sayımı başlattıktan
                  sonra barkodu okutmanız yeterli — otomatik +1 eklenir.
                </p>
                <div>
                  <label className="block text-xs font-medium text-stone-500 mb-1">
                    Sayımı yapan
                  </label>
                  <input
                    className="w-full max-w-xs border border-stone-300 rounded-lg px-3 py-2 text-sm"
                    value={countBy}
                    onChange={(e) => setCountBy(e.target.value)}
                    placeholder="Adınız"
                  />
                </div>
                <button
                  onClick={startCount}
                  className="px-5 py-2.5 rounded-lg bg-amber-600 text-white hover:bg-amber-700 font-medium"
                >
                  Sayımı Başlat
                </button>
              </div>
            )}

            {countSession && !countReport && (
              <div className="space-y-3">
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-amber-900">
                      Sayım #{countSession.id} devam ediyor
                    </div>
                    <div className="text-xs text-amber-700">
                      {countSession.counted_by} · {countSession.started_at}
                    </div>
                  </div>
                  <button
                    onClick={finishCount}
                    className="px-4 py-2 text-sm rounded-lg bg-stone-800 text-white hover:bg-stone-900"
                  >
                    Sayımı Bitir
                  </button>
                </div>

                {/* Scan input – USB scanner target */}
                <div className="bg-white rounded-xl border-2 border-amber-400 p-4">
                  <label className="block text-xs font-medium text-stone-500 mb-1">
                    Barkod Okut (USB okuyucu veya elle yazıp Enter)
                  </label>
                  <input
                    ref={scanRef}
                    className="w-full border border-stone-300 rounded-lg px-4 py-3 text-lg font-mono tracking-wide focus:outline-none focus:ring-2 focus:ring-amber-400"
                    value={scanInput}
                    onChange={(e) => setScanInput(e.target.value)}
                    onKeyDown={onScanKeyDown}
                    placeholder="Barkodu okutun…"
                    autoFocus
                  />
                  {lastScan && (
                    <div
                      className={`mt-3 p-3 rounded-lg text-sm ${
                        lastScan.found
                          ? "bg-green-50 text-green-800 border border-green-200"
                          : "bg-red-50 text-red-800 border border-red-200"
                      }`}
                    >
                      {lastScan.found && lastScan.product ? (
                        <div className="flex justify-between items-center">
                          <div>
                            <div className="font-semibold">
                              {lastScan.product.name}
                            </div>
                            <div className="text-xs opacity-80">
                              Sistem: {formatQty(lastScan.product.stock_qty)}{" "}
                              {lastScan.product.unit} · Barkod:{" "}
                              {lastScan.product.barcode}
                            </div>
                          </div>
                          <div className="text-2xl font-bold tabular-nums">
                            {formatQty(lastScan.counted_qty)}
                          </div>
                        </div>
                      ) : (
                        lastScan.message
                      )}
                    </div>
                  )}
                </div>

                {/* Live count lines */}
                {countLines.length > 0 && (
                  <div className="bg-white rounded-xl border border-stone-200 overflow-hidden">
                    <table className="w-full text-sm">
                      <thead className="bg-stone-50 text-xs text-stone-500 uppercase">
                        <tr>
                          <th className="px-3 py-2 text-left">Ürün</th>
                          <th className="px-3 py-2 text-right">Sistem</th>
                          <th className="px-3 py-2 text-right">Sayılan</th>
                          <th className="px-3 py-2 text-right">Fark</th>
                        </tr>
                      </thead>
                      <tbody>
                        {countLines.map((l) => (
                          <tr
                            key={l.barcode}
                            className="border-t border-stone-100"
                          >
                            <td className="px-3 py-2">
                              <div className="font-medium">{l.name}</div>
                              <div className="text-xs text-stone-400 font-mono">
                                {l.barcode}
                              </div>
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums">
                              {formatQty(l.system_qty)}
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums font-semibold">
                              {formatQty(l.counted_qty)}
                            </td>
                            <td
                              className={`px-3 py-2 text-right tabular-nums font-medium ${
                                l.difference < 0
                                  ? "text-red-600"
                                  : l.difference > 0
                                  ? "text-green-600"
                                  : "text-stone-400"
                              }`}
                            >
                              {l.difference > 0 ? "+" : ""}
                              {formatQty(l.difference)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <div className="px-3 py-2 bg-stone-50 border-t text-xs text-stone-500">
                      {countLines.length} ürün okutuldu
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Count report after finish */}
            {countReport && (
              <div className="space-y-3">
                <div className="bg-white rounded-xl border border-stone-200 p-5">
                  <h2 className="text-lg font-semibold mb-1">Sayım Raporu</h2>
                  <p className="text-sm text-stone-500 mb-4">
                    #{countReport.session.id} ·{" "}
                    {countReport.session.counted_by} ·{" "}
                    {countReport.session.finished_at}
                  </p>
                  <div className="grid grid-cols-3 gap-3 mb-4">
                    <div className="bg-green-50 rounded-lg p-3 text-center">
                      <div className="text-2xl font-bold text-green-700">
                        {countReport.match_count}
                      </div>
                      <div className="text-xs text-green-600">Eşleşen</div>
                    </div>
                    <div className="bg-red-50 rounded-lg p-3 text-center">
                      <div className="text-2xl font-bold text-red-700">
                        {countReport.missing_count}
                      </div>
                      <div className="text-xs text-red-600">Eksik</div>
                    </div>
                    <div className="bg-blue-50 rounded-lg p-3 text-center">
                      <div className="text-2xl font-bold text-blue-700">
                        {countReport.excess_count}
                      </div>
                      <div className="text-xs text-blue-600">Fazla</div>
                    </div>
                  </div>

                  <div className="overflow-auto max-h-72 border rounded-lg">
                    <table className="w-full text-sm">
                      <thead className="bg-stone-50 text-xs text-stone-500 uppercase sticky top-0">
                        <tr>
                          <th className="px-3 py-2 text-left">Ürün</th>
                          <th className="px-3 py-2 text-right">Sistem</th>
                          <th className="px-3 py-2 text-right">Sayılan</th>
                          <th className="px-3 py-2 text-right">Fark</th>
                        </tr>
                      </thead>
                      <tbody>
                        {countReport.lines.map((l) => (
                          <tr
                            key={l.barcode}
                            className={`border-t border-stone-100 ${
                              l.difference !== 0 ? "bg-amber-50/40" : ""
                            }`}
                          >
                            <td className="px-3 py-2 font-medium">{l.name}</td>
                            <td className="px-3 py-2 text-right tabular-nums">
                              {formatQty(l.system_qty)} {l.unit}
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums font-semibold">
                              {formatQty(l.counted_qty)}
                            </td>
                            <td
                              className={`px-3 py-2 text-right tabular-nums font-medium ${
                                l.difference < 0
                                  ? "text-red-600"
                                  : l.difference > 0
                                  ? "text-green-600"
                                  : ""
                              }`}
                            >
                              {l.difference > 0 ? "+" : ""}
                              {formatQty(l.difference)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex gap-2 mt-4">
                    <button
                      onClick={applyCount}
                      className="px-5 py-2.5 rounded-lg bg-amber-600 text-white hover:bg-amber-700 font-medium"
                    >
                      Stokları Güncelle
                    </button>
                    <button
                      onClick={() => {
                        setCountSession(null);
                        setCountReport(null);
                        setCountLines([]);
                      }}
                      className="px-4 py-2 rounded-lg border border-stone-300 text-stone-600 hover:bg-stone-50"
                    >
                      Kapat (güncellemeden)
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── RAPORLAR ────────────────────────────────────── */}
        {tab === "reports" && (
          <div className="space-y-4">
            {summary && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className="bg-white rounded-xl border border-stone-200 p-4">
                  <div className="text-2xl font-bold">
                    {summary.total_products}
                  </div>
                  <div className="text-xs text-stone-500">Toplam Ürün</div>
                </div>
                <div className="bg-white rounded-xl border border-stone-200 p-4">
                  <div className="text-2xl font-bold text-red-600">
                    {summary.low_stock_count}
                  </div>
                  <div className="text-xs text-stone-500">Kritik Stok</div>
                </div>
                <div className="bg-white rounded-xl border border-stone-200 p-4">
                  <div className="text-2xl font-bold text-stone-400">
                    {summary.zero_stock_count}
                  </div>
                  <div className="text-xs text-stone-500">Sıfır Stok</div>
                </div>
                <div className="bg-white rounded-xl border border-stone-200 p-4">
                  <div className="text-sm font-medium truncate">
                    {summary.last_count_date ?? "—"}
                  </div>
                  <div className="text-xs text-stone-500">Son Sayım</div>
                </div>
              </div>
            )}

            <div className="bg-white rounded-xl border border-stone-200 overflow-hidden">
              <div className="px-4 py-3 border-b border-stone-100 font-medium">
                Kritik Stok Altındaki Ürünler
              </div>
              {lowStock.length === 0 ? (
                <div className="p-6 text-center text-stone-400 text-sm">
                  Kritik stokta ürün yok 🎉
                </div>
              ) : (
                <table className="w-full text-sm">
                  <thead className="bg-stone-50 text-xs text-stone-500 uppercase">
                    <tr>
                      <th className="px-3 py-2 text-left">Ürün</th>
                      <th className="px-3 py-2 text-right">Stok</th>
                      <th className="px-3 py-2 text-right">Kritik</th>
                      <th className="px-3 py-2 text-left">Birim</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lowStock.map((item) => (
                      <tr
                        key={item.barcode}
                        className="border-t border-stone-100 bg-red-50/40"
                      >
                        <td className="px-3 py-2 font-medium">{item.name}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-red-600 font-semibold">
                          {formatQty(item.stock_qty)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatQty(item.critical_stock)}
                        </td>
                        <td className="px-3 py-2 text-stone-500">{item.unit}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {recentCounts.length > 0 && (
              <div className="bg-white rounded-xl border border-stone-200 overflow-hidden">
                <div className="px-4 py-3 border-b border-stone-100 font-medium">
                  Son Sayımlar
                </div>
                <table className="w-full text-sm">
                  <thead className="bg-stone-50 text-xs text-stone-500 uppercase">
                    <tr>
                      <th className="px-3 py-2 text-left">#</th>
                      <th className="px-3 py-2 text-left">Yapan</th>
                      <th className="px-3 py-2 text-left">Başlangıç</th>
                      <th className="px-3 py-2 text-left">Bitiş</th>
                      <th className="px-3 py-2 text-left">Durum</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentCounts.map((c) => (
                      <tr key={c.id} className="border-t border-stone-100">
                        <td className="px-3 py-2">{c.id}</td>
                        <td className="px-3 py-2">{c.counted_by}</td>
                        <td className="px-3 py-2 text-xs">{c.started_at}</td>
                        <td className="px-3 py-2 text-xs">
                          {c.finished_at ?? "—"}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`text-xs px-2 py-0.5 rounded-full ${
                              c.status === "finished"
                                ? "bg-green-100 text-green-700"
                                : "bg-amber-100 text-amber-700"
                            }`}
                          >
                            {c.status === "finished" ? "Bitti" : "Açık"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ── AYARLAR ─────────────────────────────────────── */}
        {tab === "settings" && (
          <div className="max-w-xl space-y-5">
            <div className="bg-white rounded-xl border border-stone-200 p-5 space-y-4">
              <h2 className="font-semibold">İş Yeri</h2>
              <div>
                <label className="block text-xs font-medium text-stone-500 mb-1">
                  İş yeri / marka adı (etiketlerde görünür)
                </label>
                <input
                  className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
                  value={settings.shop_name}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, shop_name: e.target.value }))
                  }
                />
              </div>
            </div>

            <div className="bg-white rounded-xl border border-stone-200 p-5 space-y-4">
              <h2 className="font-semibold">Excel Sütun Eşlemesi</h2>
              <p className="text-xs text-stone-500">
                1 tabanlı indeks. 0 = otomatik tespit.
              </p>
              <div className="grid grid-cols-2 gap-3">
                {(
                  [
                    ["start_row", "Başlama satırı"],
                    ["barcode_col", "Barkod sütunu"],
                    ["stock_col", "Stok kodu sütunu"],
                    ["name_col", "Ürün adı sütunu"],
                    ["price_col", "Fiyat sütunu"],
                  ] as const
                ).map(([key, label]) => (
                  <div key={key}>
                    <label className="block text-xs font-medium text-stone-500 mb-1">
                      {label}
                    </label>
                    <input
                      type="number"
                      min={0}
                      className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
                      value={settings.columns[key]}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          columns: {
                            ...s.columns,
                            [key]: parseInt(e.target.value) || 0,
                          },
                        }))
                      }
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-white rounded-xl border border-stone-200 p-5 space-y-4">
              <h2 className="font-semibold">Uyarı Kanalları (opsiyonel)</h2>
              <p className="text-xs text-stone-500">
                Kritik stok uyarıları için. Şimdilik bilgilendirme amaçlı
                saklanır; otomatik gönderim sonraki sürümde eklenecek.
              </p>
              <div>
                <label className="block text-xs font-medium text-stone-500 mb-1">
                  Telegram Bot Token
                </label>
                <input
                  className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm font-mono"
                  value={settings.telegram_bot_token}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      telegram_bot_token: e.target.value,
                    }))
                  }
                  placeholder="123456:ABC-DEF..."
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-500 mb-1">
                  Telegram Chat ID
                </label>
                <input
                  className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm font-mono"
                  value={settings.telegram_chat_id}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      telegram_chat_id: e.target.value,
                    }))
                  }
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-500 mb-1">
                  WhatsApp Numarası
                </label>
                <input
                  className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
                  value={settings.whatsapp_number}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      whatsapp_number: e.target.value,
                    }))
                  }
                  placeholder="+90 5xx xxx xx xx"
                />
              </div>
            </div>

            <div className="flex gap-2">
              <button
                onClick={saveSettings}
                className="px-5 py-2.5 rounded-lg bg-amber-600 text-white hover:bg-amber-700 font-medium"
              >
                Ayarları Kaydet
              </button>
              <button
                onClick={async () => {
                  if (!confirm("Tüm ürünler silinecek. Emin misiniz?")) return;
                  await invoke("clear_database");
                  setStatus("Veritabanı temizlendi.");
                  await loadProducts();
                  await refreshStats();
                }}
                className="px-4 py-2 rounded-lg border border-red-300 text-red-600 hover:bg-red-50 text-sm"
              >
                Tüm Ürünleri Sil
              </button>
            </div>
          </div>
        )}
      </main>

      <footer className="border-t border-stone-200 bg-white px-5 py-2 text-xs text-stone-500 flex justify-between shrink-0">
        <span>SQLite · Offline · USB Barkod · Tauri 2</span>
        <span>v0.3.0</span>
      </footer>

      {editProduct !== undefined && (
        <ProductModal
          product={editProduct}
          onClose={() => setEditProduct(undefined)}
          onSave={saveProduct}
        />
      )}
    </div>
  );
}

function App() {
  const [label, setLabel] = useState<string | null>(null);

  useEffect(() => {
    setLabel(getCurrentWindow().label);
  }, []);

  if (label === null) return null;
  if (label === "print") return <PrintWindow />;
  return <MainWindow />;
}

export default App;

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { emit, listen } from "@tauri-apps/api/event";
import { QRCode } from "./qrcode.js";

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
}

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
};


/** 85.00 → "85" · 85.50 → "85,50" · 85.5 → "85,50" */
function formatPrice(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  if (Number.isInteger(rounded)) {
    return String(rounded);
  }
  return rounded.toFixed(2).replace(".", ",");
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
      svg.setAttribute("width", "70");
      svg.setAttribute("height", "70");
      el.appendChild(svg);
    } catch (e) {
      console.warn("QR oluşturulamadı:", e);
      el.textContent = "QR?";
    }
  }, [value]);

  if (!value.trim()) return null;
  return <div ref={containerRef} className="label-qr-wrap-inner" />;
}

/* ============================================================
   PRINT WINDOW – butik etiket
   ============================================================ */
function PrintWindow() {
  const [items, setItems] = useState<LabelItem[]>([]);
  const [shopName, setShopName] = useState("Kuruyemiş Atölyesi");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let unlisten: (() => void) | undefined;

    (async () => {
      try {
        const raw = localStorage.getItem("etiketasistan-print-items");
        if (raw) {
          const parsed = JSON.parse(raw) as LabelItem[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            setItems(parsed);
            setReady(true);
          }
        }
        const sn = localStorage.getItem("etiketasistan-shop-name");
        if (sn) setShopName(sn);
      } catch {
        /* ignore */
      }

      unlisten = await listen<{ items: LabelItem[]; shopName?: string }>(
        "print-items",
        (event) => {
          setItems(event.payload.items);
          if (event.payload.shopName) setShopName(event.payload.shopName);
          setReady(true);
          try {
            localStorage.setItem(
              "etiketasistan-print-items",
              JSON.stringify(event.payload.items)
            );
            if (event.payload.shopName) {
              localStorage.setItem(
                "etiketasistan-shop-name",
                event.payload.shopName
              );
            }
          } catch {
            /* ignore */
          }
        }
      );

      await emit("print-window-ready");
    })();

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const handlePrint = () => window.print();
  const handleClose = async () => {
    await getCurrentWindow().close();
  };

  if (!ready) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white text-surface-700 text-sm">
        Etiketler yükleniyor...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#faf8f5] flex flex-col">
      <div className="no-print sticky top-0 z-10 bg-white border-b border-stone-200 px-4 py-2.5 flex items-center justify-between gap-2 shadow-sm">
        <span className="text-sm font-medium text-stone-700 tracking-wide">
          Butik Etiket Önizleme · {items.length} adet
        </span>
        <div className="flex gap-2">
          <button
            onClick={handlePrint}
            className="px-4 py-1.5 bg-stone-800 text-white text-sm font-medium rounded-full hover:bg-stone-900 transition"
          >
            Yazdır
          </button>
          <button
            onClick={handleClose}
            className="px-3 py-1.5 bg-stone-100 text-stone-700 text-sm rounded-full hover:bg-stone-200 transition"
          >
            Kapat
          </button>
        </div>
      </div>

      <div className="labels-sheet flex-1 p-5 flex flex-col items-center gap-5">
        {items.map((item, idx) => {
          const priceStr = formatPrice(item.price);
          const qrValue = item.barcode || item.name;

          return (
            <div key={`${item.barcode}-${idx}`} className="price-label">
              <div className="label-brand">{shopName}</div>
              <div className="label-name">{item.name}</div>
              <div className="label-divider" />
              <div className="label-price">
                <span className="price-amount">{priceStr}</span>
                <span className="price-currency">₺</span>
              </div>
              <div className="label-bottom">
                <LabelQR value={qrValue} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ============================================================
   MAIN WINDOW
   ============================================================ */
function MainWindow() {
  const [productCount, setProductCount] = useState(0);
  const [items, setItems] = useState<LabelItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [statusType, setStatusType] = useState<"ok" | "err" | "info">("info");
  const [selectAll, setSelectAll] = useState(true);
  const [showSettings, setShowSettings] = useState(false);
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const refreshStats = useCallback(async () => {
    try {
      const res = await invoke<{ product_count: number }>("get_db_stats");
      setProductCount(res.product_count);
    } catch {
      setProductCount(0);
    }
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      const s = await invoke<any>("get_settings");
      // Eski header_row alanını start_row'a taşı (geriye uyumluluk)
      const cols = s.columns || {};
      const start_row =
        typeof cols.start_row === "number"
          ? cols.start_row
          : typeof cols.header_row === "number"
            ? cols.header_row
            : 0;
      setSettings({
        columns: {
          start_row,
          barcode_col: cols.barcode_col ?? 0,
          stock_col: cols.stock_col ?? 0,
          name_col: cols.name_col ?? 0,
          price_col: cols.price_col ?? 0,
        },
        shop_name: s.shop_name || defaultSettings.shop_name,
        last_excel_path: s.last_excel_path || "",
      });
      setSettingsDirty(false);
    } catch {
      setSettings(defaultSettings);
    }
  }, []);

  useEffect(() => {
    refreshStats();
    loadSettings();
  }, [refreshStats, loadSettings]);

  const showMsg = (msg: string, type: "ok" | "err" | "info" = "info") => {
    setStatusMsg(msg);
    setStatusType(type);
    if (type !== "err") {
      setTimeout(() => setStatusMsg(null), 4000);
    }
  };

  const handleLoadExcel = async () => {
    try {
      const selected = await open({
        multiple: false,
        filters: [
          { name: "Excel", extensions: ["xlsx", "xls", "xlsb", "ods", "csv"] },
        ],
      });
      if (!selected || Array.isArray(selected)) return;

      setLoading(true);
      // En güncel ayarları kullan
      const res = await invoke<LoadResult>("load_excel", {
        path: selected,
        settings: settingsRef.current,
      });
      setItems(res.items);
      setSelectAll(true);
      setSettingsDirty(false);
      showMsg(res.message, "ok");
      await refreshStats();
      await loadSettings();
    } catch (e) {
      showMsg(String(e), "err");
      setItems([]);
    } finally {
      setLoading(false);
    }
  };

  const handleRefresh = async () => {
    const current = settingsRef.current;
    const path = (current.last_excel_path || "").trim();
    if (!path) {
      showMsg("Önce bir Excel dosyası yükleyin.", "err");
      return;
    }
    try {
      setLoading(true);
      // En güncel ayarları kullan (input değişikliği hemen yansısın)
      const res = await invoke<LoadResult>("load_excel", {
        path,
        settings: current,
      });
      setItems(res.items);
      setSelectAll(true);
      setSettingsDirty(false);
      showMsg(res.message, "ok");
      await refreshStats();
      await loadSettings();
    } catch (e) {
      showMsg(String(e), "err");
    } finally {
      setLoading(false);
    }
  };

  const handleSaveSettings = async () => {
    try {
      const msg = await invoke<string>("save_settings", { settings });
      setSettingsDirty(false);
      showMsg(msg, "ok");
    } catch (e) {
      showMsg(String(e), "err");
    }
  };

  const updateCol = (key: keyof ColumnMapping, value: number) => {
    setSettings((prev) => {
      const next = {
        ...prev,
        columns: { ...prev.columns, [key]: value },
      };
      // Otomatik SQLite kaydı
      invoke<string>("save_settings", { settings: next })
        .then(() => setSettingsDirty(false))
        .catch(() => setSettingsDirty(true));
      return next;
    });
  };

  const toggleItem = (idx: number) => {
    setItems((prev) =>
      prev.map((it, i) => (i === idx ? { ...it, selected: !it.selected } : it))
    );
  };

  const toggleSelectAll = () => {
    const next = !selectAll;
    setSelectAll(next);
    setItems((prev) => prev.map((it) => ({ ...it, selected: next })));
  };

  const handlePrint = async () => {
    const selected = items.filter((i) => i.selected);
    if (selected.length === 0) {
      showMsg("Yazdırılacak ürün seçilmedi.", "err");
      return;
    }

    try {
      localStorage.setItem(
        "etiketasistan-print-items",
        JSON.stringify(selected)
      );
      localStorage.setItem("etiketasistan-shop-name", settings.shop_name);

      const existing = await WebviewWindow.getByLabel("print");
      if (existing) {
        await existing.setFocus();
        await emit("print-items", {
          items: selected,
          shopName: settings.shop_name,
        });
        return;
      }

      const printWin = new WebviewWindow("print", {
        url: "/",
        title: "Etiket Önizleme – EtiketAsistan",
        width: 400,
        height: 700,
        minWidth: 340,
        minHeight: 480,
        resizable: true,
        center: true,
        visible: true,
        focus: true,
        decorations: true,
      });

      printWin.once("tauri://created", async () => {
        setTimeout(async () => {
          await emit("print-items", {
            items: selected,
            shopName: settings.shop_name,
          });
        }, 300);
      });

      printWin.once("tauri://error", (e) => {
        showMsg("Print penceresi açılamadı: " + String(e), "err");
      });
    } catch (e) {
      showMsg("Pencere açılamadı: " + String(e), "err");
    }
  };

  const handleClearDb = async () => {
    if (!confirm("Tüm veritabanı silinecek. Emin misiniz?")) return;
    try {
      await invoke("clear_database");
      setProductCount(0);
      setItems([]);
      showMsg("Veritabanı temizlendi.", "ok");
    } catch (e) {
      showMsg(String(e), "err");
    }
  };

  const selectedCount = items.filter((i) => i.selected).length;

  return (
    <div className="min-h-screen flex flex-col bg-stone-50">
      <header className="bg-white border-b border-stone-200 px-5 py-3 flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-stone-900">
            EtiketAsistan
          </h1>
          <p className="text-xs text-stone-500">
            Excel’den etiket · Butik kuruyemiş
          </p>
        </div>
        <div className="text-right text-sm">
          <span className="text-stone-500">Veritabanı: </span>
          <span className="font-medium text-stone-800">{productCount} ürün</span>
        </div>
      </header>

      <div className="bg-white border-b border-stone-200 px-5 py-2.5 flex flex-wrap gap-2 items-center">
        <button
          onClick={handleLoadExcel}
          disabled={loading}
          className="px-4 py-1.5 bg-stone-800 text-white text-sm rounded-full hover:bg-stone-900 disabled:opacity-50"
        >
          Excel Yükle
        </button>
        <button
          onClick={handleRefresh}
          disabled={loading || !(settings.last_excel_path || "").trim()}
          title={settings.last_excel_path || "Önce Excel yükleyin"}
          className="px-4 py-1.5 bg-sky-700 text-white text-sm rounded-full hover:bg-sky-800 disabled:opacity-50"
        >
          Yenile
        </button>
        <button
          onClick={handlePrint}
          disabled={loading || selectedCount === 0}
          className="px-4 py-1.5 bg-emerald-700 text-white text-sm rounded-full hover:bg-emerald-800 disabled:opacity-50"
        >
          Etiket Yazdır ({selectedCount})
        </button>
        <button
          onClick={() => setShowSettings((v) => !v)}
          className={`px-3 py-1.5 text-sm rounded-full border ${
            showSettings
              ? "bg-amber-50 border-amber-300 text-amber-900"
              : "bg-white border-stone-200 text-stone-700 hover:bg-stone-50"
          }`}
        >
          Ayarlar
        </button>
        <button
          onClick={handleClearDb}
          disabled={loading}
          className="px-3 py-1.5 bg-stone-100 text-stone-600 text-sm rounded-full hover:bg-stone-200 ml-auto"
        >
          DB Temizle
        </button>
      </div>

      {showSettings && (
        <div className="bg-amber-50/80 border-b border-amber-200 px-5 py-4">
          <div className="max-w-3xl">
            <h2 className="text-sm font-semibold text-amber-900 mb-1">
              Excel satır / sütun ayarları
            </h2>
            <p className="text-xs text-amber-800/80 mb-3 leading-relaxed">
              Numaralar <strong>1’den başlar</strong> (Excel’de A=1, B=2, C=3…).
              <br />
              <strong>Başlama satırı</strong>: ürün verilerinin okunmaya başlanacağı satır.
              Örnek dosyada başlık 4. satırda → buraya <strong>5</strong> yazın.
              Değiştirdikten sonra <strong>Yenile</strong> ile Excel yeniden okunur.
              0 = otomatik bul. Boş satırlar otomatik atlanır.
              <br />
              <strong>0</strong> = otomatik bul. Elle yazdığın sütun numarası birebir kullanılır.
              <br />
              Ayarlar değişince otomatik kaydedilir. <strong>Yenile</strong> ile mevcut Excel
              yeni ayarlarla yeniden okunur.
            </p>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3 mb-3">
              <label className="text-xs text-stone-700">
                Başlama satırı
                <input
                  type="number"
                  min={0}
                  className="mt-1 w-full rounded border border-stone-300 px-2 py-1.5 text-sm"
                  value={settings.columns.start_row}
                  onChange={(e) =>
                    updateCol("start_row", parseInt(e.target.value) || 0)
                  }
                />
              </label>
              <label className="text-xs text-stone-700">
                Barkod sütunu
                <input
                  type="number"
                  min={0}
                  className="mt-1 w-full rounded border border-stone-300 px-2 py-1.5 text-sm"
                  value={settings.columns.barcode_col}
                  onChange={(e) =>
                    updateCol("barcode_col", parseInt(e.target.value) || 0)
                  }
                />
              </label>
              <label className="text-xs text-stone-700">
                Stok kodu sütunu
                <input
                  type="number"
                  min={0}
                  className="mt-1 w-full rounded border border-stone-300 px-2 py-1.5 text-sm"
                  value={settings.columns.stock_col}
                  onChange={(e) =>
                    updateCol("stock_col", parseInt(e.target.value) || 0)
                  }
                />
              </label>
              <label className="text-xs text-stone-700">
                Ürün adı sütunu
                <input
                  type="number"
                  min={0}
                  className="mt-1 w-full rounded border border-stone-300 px-2 py-1.5 text-sm"
                  value={settings.columns.name_col}
                  onChange={(e) =>
                    updateCol("name_col", parseInt(e.target.value) || 0)
                  }
                />
              </label>
              <label className="text-xs text-stone-700">
                Fiyat (TL) sütunu
                <input
                  type="number"
                  min={0}
                  className="mt-1 w-full rounded border border-stone-300 px-2 py-1.5 text-sm"
                  value={settings.columns.price_col}
                  onChange={(e) =>
                    updateCol("price_col", parseInt(e.target.value) || 0)
                  }
                />
              </label>
              <label className="text-xs text-stone-700 col-span-2 sm:col-span-1">
                İş yeri adı (etiket)
                <input
                  type="text"
                  className="mt-1 w-full rounded border border-stone-300 px-2 py-1.5 text-sm"
                  value={settings.shop_name}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSettings((p) => {
                      const next = { ...p, shop_name: val };
                      invoke<string>("save_settings", { settings: next })
                        .then(() => setSettingsDirty(false))
                        .catch(() => setSettingsDirty(true));
                      return next;
                    });
                  }}
                />
              </label>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={handleSaveSettings}
                disabled={!settingsDirty}
                className="px-4 py-1.5 bg-amber-700 text-white text-sm rounded-full hover:bg-amber-800 disabled:opacity-40"
              >
                Ayarları Kaydet
              </button>
              {settingsDirty && (
                <span className="text-xs text-amber-700">Kaydedilmemiş değişiklik var</span>
              )}
            </div>
          </div>
        </div>
      )}

      {statusMsg && (
        <div
          className={`px-5 py-2 text-sm ${
            statusType === "ok"
              ? "bg-emerald-50 text-emerald-800 border-b border-emerald-100"
              : statusType === "err"
              ? "bg-red-50 text-red-800 border-b border-red-100"
              : "bg-sky-50 text-sky-800 border-b border-sky-100"
          }`}
        >
          {statusMsg}
        </div>
      )}

      <main className="flex-1 p-4 overflow-auto">
        {loading && (
          <div className="text-center text-stone-500 py-12 text-sm">
            İşleniyor...
          </div>
        )}

        {!loading && items.length === 0 && (
          <div className="max-w-md mx-auto mt-16 text-center text-stone-600 text-sm leading-relaxed">
            <p className="font-medium text-stone-800 mb-2">Başlamak için</p>
            <ol className="text-left list-decimal list-inside space-y-1.5">
              <li>Gerekirse <strong>Ayarlar</strong>’dan sütun numaralarını gir.</li>
              <li>
                <strong>Excel Yükle</strong> ile toptancı listesini seç.
              </li>
              <li>İstemediğin satırların işaretini kaldır.</li>
              <li>
                <strong>Etiket Yazdır</strong> ile butik etiketleri al.
              </li>
            </ol>
          </div>
        )}

        {!loading && items.length > 0 && (
          <div className="bg-white border border-stone-200 rounded-xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full table-compact text-left">
                <thead className="bg-stone-50 border-b border-stone-200 text-xs text-stone-500 uppercase tracking-wide">
                  <tr>
                    <th className="w-10 px-3 py-2">
                      <input
                        type="checkbox"
                        checked={selectAll}
                        onChange={toggleSelectAll}
                        className="rounded"
                      />
                    </th>
                    <th className="px-3 py-2">Ürün Adı</th>
                    <th className="px-3 py-2">Barkod</th>
                    <th className="px-3 py-2">Stok</th>
                    <th className="px-3 py-2 text-right">Fiyat (TL)</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item, idx) => (
                    <tr
                      key={`${item.barcode}-${idx}`}
                      className="border-b border-stone-100 hover:bg-stone-50/80"
                    >
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          checked={item.selected}
                          onChange={() => toggleItem(idx)}
                          className="rounded"
                        />
                      </td>
                      <td className="px-3 py-2 font-medium text-stone-900 max-w-xs truncate">
                        {item.name}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs text-stone-600">
                        {item.barcode || "—"}
                      </td>
                      <td className="px-3 py-2 text-xs text-stone-600">
                        {item.stock_code || "—"}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums font-medium text-stone-900">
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
      </main>

      <footer className="border-t border-stone-200 bg-white px-5 py-2 text-xs text-stone-500 flex justify-between">
        <span>HTML etiket · SQLite ayarlar · Yerel</span>
        <span>v0.2.0</span>
      </footer>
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

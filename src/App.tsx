import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { emit, listen } from "@tauri-apps/api/event";

interface ChangeItem {
  barcode: string;
  stock_code: string | null;
  name: string;
  old_price: number | null;
  new_price: number;
  status: string;
  selected: boolean;
}

interface ImportResult {
  imported: number;
  updated: number;
  message: string;
}

interface CompareResult {
  items: ChangeItem[];
  total_changed: number;
  total_new: number;
  message: string;
}

/* ============================================================
   PRINT WINDOW – HTML fiş önizleme + window.print()
   ============================================================ */
function PrintWindow() {
  const [items, setItems] = useState<ChangeItem[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let unlisten: (() => void) | undefined;

    (async () => {
      // Önce localStorage'dan dene (daha güvenilir)
      try {
        const raw = localStorage.getItem("etiketasistan-print-items");
        if (raw) {
          const parsed = JSON.parse(raw) as ChangeItem[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            setItems(parsed);
            setReady(true);
          }
        }
      } catch {
        /* ignore */
      }

      // Event ile de dinle (güncelleme için)
      unlisten = await listen<ChangeItem[]>("print-items", (event) => {
        setItems(event.payload);
        setReady(true);
        try {
          localStorage.setItem(
            "etiketasistan-print-items",
            JSON.stringify(event.payload)
          );
        } catch {
          /* ignore */
        }
      });

      await emit("print-window-ready");
    })();

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const handlePrint = () => {
    window.print();
  };

  const handleClose = async () => {
    await getCurrentWindow().close();
  };

  const now = new Date();
  const tarih = now.toLocaleString("tr-TR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  if (!ready) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white text-surface-700 text-sm">
        Fiş yükleniyor...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white flex flex-col">
      {/* Ekranda görünen kontrol barı – yazdırmada gizlenir */}
      <div className="no-print sticky top-0 z-10 bg-surface-100 border-b border-surface-200 px-4 py-2 flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-surface-800">
          Fiş Önizleme · {items.length} kalem
        </span>
        <div className="flex gap-2">
          <button
            onClick={handlePrint}
            className="px-4 py-1.5 bg-blue-600 text-white text-sm font-medium rounded hover:bg-blue-700"
          >
            Yazdır
          </button>
          <button
            onClick={handleClose}
            className="px-3 py-1.5 bg-surface-200 text-surface-800 text-sm rounded hover:bg-surface-300"
          >
            Kapat
          </button>
        </div>
      </div>

      {/* Fiş içeriği – hem ekranda hem yazıcıda görünür */}
      <div className="receipt-paper mx-auto my-4 px-3 py-2">
        <div className="text-center mb-2">
          <div className="text-base font-bold tracking-wide">ETİKET ASİSTAN</div>
          <div className="text-xs text-surface-700">Fiyat Değişim ve Güncelleme Fişi</div>
        </div>

        <div className="border-t border-dashed border-surface-400 my-2" />

        <div className="text-xs space-y-0.5 mb-2">
          <div>Tarih: {tarih}</div>
          <div>Toplam Kalem: {items.length}</div>
        </div>

        <div className="border-t border-dashed border-surface-400 my-2" />

        {items.map((item, idx) => {
          const statusLabel =
            item.status === "Zamlı"
              ? "[ZAM]"
              : item.status === "İndirim"
              ? "[İNDİRİM]"
              : item.status === "Yeni Ürün"
              ? "[YENİ]"
              : "[DEĞ]";

          let priceLine = "";
          if (item.old_price != null) {
            const diff = item.new_price - item.old_price;
            const pct = item.old_price !== 0 ? (diff / item.old_price) * 100 : 0;
            priceLine = `Eski: ${item.old_price.toFixed(2)}  Yeni: ${item.new_price.toFixed(2)}  (${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%)`;
          } else {
            priceLine = `Yeni Fiyat: ${item.new_price.toFixed(2)} TL`;
          }

          const name =
            item.name.length > 32 ? item.name.slice(0, 30) + ".." : item.name;

          return (
            <div key={`${item.barcode}-${idx}`} className="mb-2 text-xs leading-snug">
              <div className="font-semibold">
                {idx + 1}. {statusLabel}
              </div>
              <div>{name}</div>
              <div className="font-mono text-[11px]">Barkod: {item.barcode}</div>
              <div>{priceLine}</div>
              <div className="border-t border-dashed border-surface-300 mt-1.5" />
            </div>
          );
        })}

        <div className="text-center mt-3 text-xs">
          <div>Kontrol edip güncelleyin</div>
          <div className="font-medium mt-0.5">EtiketAsistan</div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================
   MAIN WINDOW
   ============================================================ */
function MainWindow() {
  const [productCount, setProductCount] = useState(0);
  const [items, setItems] = useState<ChangeItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [statusType, setStatusType] = useState<"ok" | "err" | "info">("info");
  const [selectAll, setSelectAll] = useState(true);

  const refreshStats = useCallback(async () => {
    try {
      const res = await invoke<{ product_count: number }>("get_db_stats");
      setProductCount(res.product_count);
    } catch {
      setProductCount(0);
    }
  }, []);

  useEffect(() => {
    refreshStats();
  }, [refreshStats]);

  const showMsg = (msg: string, type: "ok" | "err" | "info" = "info") => {
    setStatusMsg(msg);
    setStatusType(type);
    setTimeout(() => setStatusMsg(null), 6000);
  };

  const pickExcel = async (): Promise<string | null> => {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Excel", extensions: ["xlsx", "xls"] }],
    });
    if (selected && typeof selected === "string") return selected;
    return null;
  };

  const handleImportBaseline = async () => {
    const path = await pickExcel();
    if (!path) return;
    setLoading(true);
    try {
      const res = await invoke<ImportResult>("import_baseline", { path });
      showMsg(res.message, "ok");
      await refreshStats();
    } catch (e) {
      showMsg(String(e), "err");
    } finally {
      setLoading(false);
    }
  };

  const handleCompare = async () => {
    const path = await pickExcel();
    if (!path) return;
    setLoading(true);
    try {
      const res = await invoke<CompareResult>("compare_with_new_list", { path });
      setItems(res.items);
      setSelectAll(true);
      showMsg(res.message, "ok");
    } catch (e) {
      showMsg(String(e), "err");
      setItems([]);
    } finally {
      setLoading(false);
    }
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
      // Veriyi localStorage'a koy (print penceresi okusun)
      localStorage.setItem(
        "etiketasistan-print-items",
        JSON.stringify(selected)
      );

      const existing = await WebviewWindow.getByLabel("print");
      if (existing) {
        await existing.setFocus();
        await emit("print-items", selected);
        return;
      }

      // Ayrı, görünür print penceresi (Electron BrowserWindow gibi)
      const printWin = new WebviewWindow("print", {
        url: "/",
        title: "Fiş Önizleme – EtiketAsistan",
        width: 420,
        height: 720,
        minWidth: 360,
        minHeight: 500,
        resizable: true,
        center: true,
        visible: true,
        focus: true,
        decorations: true,
      });

      printWin.once("tauri://created", async () => {
        // Event ile de gönder (localStorage zaten yazıldı)
        setTimeout(async () => {
          await emit("print-items", selected);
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
    <div className="min-h-screen flex flex-col">
      <header className="bg-white border-b border-surface-200 px-5 py-3 flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-surface-900">
            EtiketAsistan
          </h1>
          <p className="text-xs text-surface-700">
            Fiyat karşılaştırma & termal fiş yazdırma
          </p>
        </div>
        <div className="text-right text-sm">
          <span className="text-surface-700">Veritabanı: </span>
          <span className="font-medium">{productCount} ürün</span>
        </div>
      </header>

      <div className="bg-white border-b border-surface-200 px-5 py-2.5 flex flex-wrap gap-2 items-center">
        <button
          onClick={handleImportBaseline}
          disabled={loading}
          className="px-3 py-1.5 bg-surface-800 text-white text-sm rounded hover:bg-surface-900 disabled:opacity-50"
        >
          1. Eski Listeyi Yükle
        </button>
        <button
          onClick={handleCompare}
          disabled={loading}
          className="px-3 py-1.5 bg-blue-600 text-white text-sm rounded hover:bg-blue-700 disabled:opacity-50"
        >
          2. Yeni Listeyi Karşılaştır
        </button>
        <button
          onClick={handlePrint}
          disabled={loading || selectedCount === 0}
          className="px-3 py-1.5 bg-emerald-600 text-white text-sm rounded hover:bg-emerald-700 disabled:opacity-50"
        >
          Değişenleri Yazdır ({selectedCount})
        </button>
        <button
          onClick={handleClearDb}
          disabled={loading}
          className="px-3 py-1.5 bg-surface-200 text-surface-800 text-sm rounded hover:bg-surface-300 ml-auto"
        >
          DB Temizle
        </button>
      </div>

      {statusMsg && (
        <div
          className={`px-5 py-2 text-sm border-b ${
            statusType === "ok"
              ? "bg-green-50 text-green-800 border-green-200"
              : statusType === "err"
              ? "bg-red-50 text-red-800 border-red-200"
              : "bg-blue-50 text-blue-800 border-blue-200"
          }`}
        >
          {statusMsg}
        </div>
      )}

      <main className="flex-1 overflow-auto p-4">
        {loading && (
          <div className="text-center text-sm text-surface-700 py-8">
            İşleniyor...
          </div>
        )}

        {!loading && items.length === 0 && (
          <div className="text-center text-surface-700 py-16 max-w-md mx-auto">
            <p className="font-medium mb-2">Başlamak için:</p>
            <ol className="text-sm text-left list-decimal list-inside space-y-1">
              <li>Önce mevcut (eski) fiyat listenizi Excel olarak yükleyin.</li>
              <li>Sonra tedarikçinin yeni sirkü Excel&apos;ini yükleyin.</li>
              <li>Değişen ve yeni ürünler tabloda listelenir.</li>
              <li>İstemediğiniz satırların işaretini kaldırıp yazdırın.</li>
            </ol>
          </div>
        )}

        {!loading && items.length > 0 && (
          <div className="bg-white border border-surface-200 rounded overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full table-compact">
                <thead className="bg-surface-100 border-b border-surface-200">
                  <tr>
                    <th className="w-10 text-left">
                      <input
                        type="checkbox"
                        checked={selectAll}
                        onChange={toggleSelectAll}
                        className="rounded"
                      />
                    </th>
                    <th className="text-left font-semibold text-surface-800">
                      Ürün Adı
                    </th>
                    <th className="text-left font-semibold text-surface-800">
                      Barkod
                    </th>
                    <th className="text-right font-semibold text-surface-800">
                      Eski Fiyat
                    </th>
                    <th className="text-right font-semibold text-surface-800">
                      Yeni Fiyat
                    </th>
                    <th className="text-center font-semibold text-surface-800">
                      Durum
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item, idx) => (
                    <tr
                      key={`${item.barcode}-${idx}`}
                      className={`border-b border-surface-100 ${
                        item.selected ? "bg-white" : "bg-surface-50 opacity-60"
                      }`}
                    >
                      <td>
                        <input
                          type="checkbox"
                          checked={item.selected}
                          onChange={() => toggleItem(idx)}
                          className="rounded"
                        />
                      </td>
                      <td className="font-medium text-surface-900 max-w-xs truncate">
                        {item.name}
                      </td>
                      <td className="font-mono text-xs text-surface-700">
                        {item.barcode}
                      </td>
                      <td className="text-right tabular-nums">
                        {item.old_price != null
                          ? item.old_price.toFixed(2)
                          : "—"}
                      </td>
                      <td className="text-right tabular-nums font-medium">
                        {item.new_price.toFixed(2)}
                      </td>
                      <td className="text-center">
                        <span
                          className={`badge ${
                            item.status === "Zamlı"
                              ? "badge-zam"
                              : item.status === "İndirim"
                              ? "badge-indirim"
                              : "badge-yeni"
                          }`}
                        >
                          {item.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="px-3 py-2 bg-surface-50 border-t border-surface-200 text-xs text-surface-700">
              Toplam {items.length} satır · {selectedCount} seçili
            </div>
          </div>
        )}
      </main>

      <footer className="border-t border-surface-200 bg-white px-5 py-2 text-xs text-surface-700 flex justify-between">
        <span>HTML fiş önizleme · Sistem yazdırma · Yerel SQLite</span>
        <span>v0.1.0</span>
      </footer>
    </div>
  );
}

/* ============================================================
   ROOT – pencere etiketine göre yönlendir
   ============================================================ */
function App() {
  const [label, setLabel] = useState<string | null>(null);

  useEffect(() => {
    setLabel(getCurrentWindow().label);
  }, []);

  if (label === null) {
    return null; // kısa bir an
  }

  if (label === "print") {
    return <PrintWindow />;
  }

  return <MainWindow />;
}

export default App;

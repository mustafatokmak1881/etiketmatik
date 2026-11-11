import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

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

interface PrintResult {
  success: boolean;
  message: string;
  printed_count: number;
}

function App() {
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
    setLoading(true);
    try {
      const res = await invoke<PrintResult>("print_selected", { items });
      if (res.success) {
        showMsg(`${res.printed_count} kalem yazdırıldı. ${res.message}`, "ok");
      } else {
        showMsg(res.message, "err");
      }
    } catch (e) {
      showMsg(String(e), "err");
    } finally {
      setLoading(false);
    }
  };

  const selectedCount = items.filter((i) => i.selected).length;

  return (
    <div className="min-h-screen flex flex-col">
      {/* Header */}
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

      {/* Toolbar */}
      <div className="bg-surface-50 border-b border-surface-200 px-5 py-3 flex flex-wrap gap-2 items-center">
        <button
          onClick={handleImportBaseline}
          disabled={loading}
          className="px-3 py-1.5 text-sm font-medium bg-white border border-surface-300 rounded hover:bg-surface-100 disabled:opacity-50"
        >
          1. Eski Fiyat Listesini Yükle
        </button>
        <button
          onClick={handleCompare}
          disabled={loading}
          className="px-3 py-1.5 text-sm font-medium bg-surface-800 text-white rounded hover:bg-surface-900 disabled:opacity-50"
        >
          2. Tedarikçi Excel&apos;ini Yükle
        </button>
        <div className="flex-1" />
        <button
          onClick={handlePrint}
          disabled={loading || selectedCount === 0}
          className="px-4 py-1.5 text-sm font-semibold bg-blue-700 text-white rounded hover:bg-blue-800 disabled:opacity-50"
        >
          Değişenleri Yazdır ({selectedCount})
        </button>
      </div>

      {/* Status bar */}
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

      {/* Table */}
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
        <span>Star TSP100 ESC/POS uyumlu · Yerel SQLite · İnternet gerektirmez</span>
        <span>v0.1.0</span>
      </footer>
    </div>
  );
}

export default App;

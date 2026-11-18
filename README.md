# EtiketAsistan

Mahalle / butik kuruyemişçi için sade, yerel çalışan Excel → etiket yazdırma + stok sayım uygulaması.

## Özellikler

- **Zero-Setup**: Kurulum sonrası internet gerektirmez (QR offline). SQLite yerel veritabanı.
- **Ürün Yönetimi**: Excel yükleme, manuel ekleme/düzenleme, barkod, fiyat, birim, stok, kritik stok.
- **Etiket Basma**: Zarif tipografi, ürün adı + fiyat + barkod + QR. Star TSP100 ESC/POS desteği.
- **Stok Sayımı**: USB barkod okuyucu ile sayım (klavye emülasyonu). Fark raporu, tek tıkla stok güncelleme.
- **Raporlar**: Kritik stok uyarıları, stok özeti, son sayım kayıtları.
- **Esnek sütun ayarları**: Her toptancının Excel’i farklı olabilir. Ayarlar SQLite’da kalıcı.

## Kullanım

1. **Ayarlar** → İş yeri adı ve Excel sütun numaralarını kaydet.
2. **Ürünler** veya **Etiket Bas** → Excel yükle / manuel ürün ekle.
3. **Stok Sayımı** → Sayımı başlat, USB barkod okuyucu ile ürünleri okut, bitir, fark raporunu incele, stokları güncelle.
4. **Raporlar** → Kritik stok ve özet.

## Geliştirme

```bash
npm install
npm run tauri dev
npm run tauri build
```

## Teknoloji

- Tauri 2 + React 18 + TypeScript + Tailwind CSS
- Rust: rusqlite, calamine, encoding_rs, chrono
- Offline QR (datalog/qrcode-svg)
- USB barkod okuyucu: klavye HID (Enter ile biten)

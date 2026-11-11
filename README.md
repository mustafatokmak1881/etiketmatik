# EtiketAsistan

Mahalle / butik kuruyemişçi için sade, yerel çalışan Excel → etiket yazdırma uygulaması.

## Özellikler

- **Zero-Setup**: Kurulum sonrası internet gerektirmez (QR offline). SQLite yerel veritabanı.
- **Tek Excel yükleme**: Toptancı listesini seç, ürünler tabloya gelir. Eski/yeni karşılaştırma yok.
- **Esnek sütun ayarları**: Her toptancının Excel’i farklı olabilir. Ayarlar panelinden sütun numaralarını (1 tabanlı) gir; **0 = otomatik tespit**. Ayarlar SQLite’da kalıcı.
- **Butik etiket**: Zarif tipografi, büyük ürün adı + fiyat, küçük QR.
- **Star TSP100 ESC/POS** desteği (isteğe bağlı ham fiş).

## Kullanım

1. **Ayarlar** → Gerekirse sütun numaralarını ve iş yeri adını kaydet.
2. **Excel Yükle** → Toptancı Excel’ini seç.
3. İstemediğin satırların işaretini kaldır.
4. **Etiket Yazdır** → Önizleme penceresinden yazdır.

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

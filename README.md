# EtiketAsistan

Mahalle esnafı için ultra sade, yerel çalışan fiyat karşılaştırma ve termal fiş yazdırma uygulaması.

## Özellikler

- **Zero-Setup**: Kurulum sonrası internet gerektirmez. SQLite yerel veritabanı.
- **Esnek Excel okuma**: Barkod / Stok Kodu / Ürün Adı / Fiyat sütunlarını başlık varyasyonlarından otomatik tanır.
- **Kıyaslama**: Eski liste (baseline) vs yeni tedarikçi listesi → sadece **Zamlı**, **İndirim** ve **Yeni Ürün** gösterilir.
- **Star TSP100 ESC/POS**: Türkçe karakter destekli (Windows-1254) fiyat değişim fişi basar.
- **Minimal UI**: Tailwind + sade B2B arayüz, gereksiz animasyon yok.

## Geliştirme

```bash
# Bağımlılıklar
npm install

# Geliştirme (Tauri + Vite)
npm run tauri dev

# Üretim build
npm run tauri build
```

## Kullanım

1. **Eski Fiyat Listesini Yükle** → Mevcut fiyatlarınızı SQLite'a yazar (baseline).
2. **Tedarikçi Excel'ini Yükle** → Yeni sirkü ile karşılaştırır, tabloyu doldurur.
3. İstemediğiniz satırların checkbox'ını kaldırın.
4. **Değişenleri Yazdır** → Seçilenler ESC/POS fiş olarak Star TSP100'e gider.

## Yazıcı Notu

Windows'ta yazıcı adında "TSP100", "TSP143" veya "Star" geçen bir yazıcı aranır.  
Bulunamazsa ham veri `%LOCALAPPDATA%\EtiketAsistan\son_fis_raw.bin` dosyasına kaydedilir.

## Teknoloji

- Tauri 2 + React 18 + TypeScript + Tailwind CSS
- Rust: rusqlite (bundled), calamine, encoding_rs, chrono
- ESC/POS raw print (Windows Win32 API)

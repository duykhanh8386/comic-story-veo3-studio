# Comic Story Veo 3 Studio (Standalone App / Web)

Ứng dụng **độc lập hoàn toàn** (không phụ thuộc / không sửa đổi thư mục `../phoma`) chuyên tạo video truyện tranh vẽ tay kết hợp:
- **Tham chiếu chất liệu 1 (Ảnh 2)**: `assets/references/ref-comic-world.jpg` — nhân vật, đạo cụ/item và bối cảnh truyện tranh vẽ tay.
- **Tham chiếu chất liệu 2 (Ảnh 3)**: `assets/references/ref-narrator-mascot.jpg` — Mascot Mori giấy cắt lớp đứng/đi bộ góc kể chuyện.
- **Cấu hình Veo 3 (Ảnh 1)**: `Video` → `Khung hình` (hoặc `Thành phần`) → `16:9` / `9:16` → **`Veo 3.1 - Lite [Lower Priority]`** → `4 / 6 / 8 giây` → `x1..x4`.
- **Giọng đọc kể chuyện Adam (ElevenLabs)**: Tích hợp sẵn giao thức tạo giọng đọc `pNInz6obpgDQGcFmaJgB` (`11labs`), tự đồng bộ tốc độ đọc tự nhiên (`0.92x–1.20x`) và co giãn mượt khung hình từng video con khi ghép thành 1 video lớn.

## Cách chạy

1. **Chế độ App Desktop (nhấp đúp):**
   - `launch-app.vbs` (khởi động trực tiếp không hiện cửa sổ đen)
   - hoặc `launch-app.bat`
2. **Chế độ Web Browser (`http://127.0.0.1:3200`):**
   - Nhấp đúp `launch-web.bat` → tự mở trình duyệt.
3. **Nếu máy đã cài Node.js:**
   - `npm start` (Desktop Electron)
   - `npm run web` (Web server tại `http://127.0.0.1:3200`)

## Cấu trúc thư mục

```
comic-story-studio/
├── assets/references/      # Ảnh 1 (cấu hình Veo 3), Ảnh 2 (truyện tranh), Ảnh 3 (Mascot Mori)
├── data/                   # Dữ liệu riêng: projects/, accounts/, voice-previews/
├── electron/               # Vỏ ứng dụng Desktop Electron
├── public/                 # Giao diện Web 3 bước (HTML/CSS/JS)
├── src/
│   ├── browser/            # Quản lý hồ sơ Chrome Google Flow độc lập
│   ├── veo3/               # DOM runner & RPC đọc trạng thái/tải media Veo 3
│   ├── voice/              # Giao thức ElevenLabs Adam & dữ liệu giọng đọc
│   ├── studio/             # Tách kịch bản, lưu dự án, FFmpeg & đồng bộ video lớn
│   └── server.mjs          # Express Web Server & hàng đợi tác vụ
├── launch-app.vbs
├── launch-app.bat
└── launch-web.bat
```

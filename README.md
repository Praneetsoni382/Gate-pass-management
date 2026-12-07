# SISTec Digital Gate Pass Management System

A secure, role-based, production-oriented Digital Gate Pass Management System for **Sagar Institute of Science and Technology (SISTec), Bhopal, Madhya Pradesh**.

Designed to replace manual paper gate passes with a transparent, digital approval workflow:
`STUDENT → ASSIGNED TG → HOD → DIGITAL GATE PASS`

---

## 🚀 Key Features

- **Three Authoritative Roles:**
  - **Student:** Mobile-first portal to submit gate pass requests, track approval status, and display the active digital pass.
  - **Teacher Guardian (TG):** Mobile-first portal to verify and approve/reject requests exclusively for assigned students.
  - **Head of Department (HOD):** Desktop/laptop-first portal (1440px) to manage batches, import accounts, review TG-approved passes, and grant final authorization.
- **Visual Guard Verification:**
  - Security guards visually compare the student against their live camera-registered photograph and the active digital pass screen with a live reverse countdown.
  - No barcodes, QR scanners, or physical exit time logging required.
- **Strict One-Unresolved-Request Lock:**
  - Transaction-safe locking prevents duplicate submissions while a request is pending (`PENDING_TG`, `PENDING_HOD`) or active.
- **Exact 30-Minute Validity & Live Countdown:**
  - Backend calculates `expiresAt = hodApprovedAt + 30 minutes`.
  - Pass automatically transitions to `EXPIRED` at 00:00.
  - Device clock tampering cannot extend pass validity.
- **Privacy & Security First:**
  - Synthetic login identifiers (`abc+527@sistec.com` for students, `xyz+184@tg.com` for TGs).
  - One-time Excel credential distribution; plaintext passwords are never stored in Firestore.
  - Mandatory first-login password change and real recovery email verification.
  - Private Cloud Storage paths for student registration photographs.

---

## 🛠️ Technology Stack

- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, Lucide Icons, Zod, ExcelJS.
- **Backend:** Node.js Express server (`server.ts`) with Firebase Admin SDK and Vercel/Node API routes.
- **Database:** Cloud Firestore.
- **Storage:** Firebase Cloud Storage.
- **Authentication:** Firebase Authentication with Custom Claims (`HOD`, `TG`, `STUDENT`).
- **Testing & Emulation:** Firebase Emulator Suite, Vitest.

---

## 📁 Repository Structure

```
Gate-pass-management/
├── .firebaserc                     # Active Firebase project configuration
├── firebase.json                   # Hosting, Firestore, Storage & Emulator config
├── firestore.rules                 # Strict least-privilege Firestore security rules
├── firestore.indexes.json          # Composite query indexes
├── storage.rules                   # Private camera photo storage rules
├── .env.example                    # Environment template
├── public/
│   └── assets/
│       ├── sistec-logo.png         # Official SISTec emblem
│       └── gatepass-reference.jpg  # Approved visual reference pass
├── src/
│   ├── types/                      # Domain interfaces and Zod schemas
│   ├── utils/                      # IST date helpers, ID generators
│   ├── firebase.ts                 # Client SDK initialization
│   ├── App.tsx                     # Foundational shell & visual pass view
│   ├── main.tsx
│   └── index.css                   # Tailwind styles + A4 print CSS
├── server.ts                       # Express & Vite development server
├── api/                            # Serverless / backend API routes
└── Digital_Gate_Pass_Project_Blueprint/ # Master reference specifications
```

---

## 💻 Local Development & Deployment

1. **Clone the repository:**
   ```bash
   git clone https://github.com/Praneetsoni382/Gate-pass-management.git
   cd Gate-pass-management
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Configure environment:**
   Copy `.env.example` to `.env` and fill in your Firebase and mailer/push credentials.
   ```bash
   cp .env.example .env
   ```

4. **Start development server:**
   ```bash
   npm run dev
   ```

5. **Build for production:**
   ```bash
   npm run build
   ```



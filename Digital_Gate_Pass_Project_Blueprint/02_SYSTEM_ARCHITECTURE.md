# System Architecture — SISTec Digital Gate Pass Management System

**Status:** Approved Technical Architecture  
**Primary Engine:** Google Antigravity (Firebase MCP Integration)  
**Backend:** Firebase Cloud Functions (Node.js/TypeScript) + Firebase Admin SDK  
**Database:** Cloud Firestore  
**Storage:** Firebase Cloud Storage (Private rules)  
**Frontend:** React (TypeScript, Vite, Tailwind CSS)  
**Single Repository:** Private GitHub repository, `main` branch only  

---

## 1. System Block Diagram

```mermaid
flowchart TD
    subgraph Clients["Client Layer (Responsive React App)"]
        S["Student Portal (Mobile-First)"]
        T["Teacher Guardian Portal (Mobile-First)"]
        H["HOD Portal (Desktop-First, 1440px)"]
    end

    subgraph Security["Security & Identity Boundary"]
        AUTH["Firebase Authentication (Synthetic IDs + Temp Passwords)"]
        RULES["Firestore & Storage Security Rules (Least Privilege)"]
        LOCK["Transactional Request Lock (studentRequestLocks)"]
    end

    subgraph Backend["Trusted Backend Layer (Cloud Functions)"]
        CF_AUTH["Auth & Provisioning Controller"]
        CF_REQ["Request & State Machine Controller"]
        CF_EXP["30-Min Expiry & Validation Controller"]
        CF_AUD["Append-Only Audit Logger"]
    end

    subgraph Data["Persistence Layer"]
        FS[("Cloud Firestore")]
        ST[("Firebase Storage (Private Photos)")]
    end

    Clients --> AUTH
    Clients --> RULES
    Clients --> Backend
    Backend --> FS
    Backend --> ST
    FS --> Clients
```

---

## 2. Core Architectural Decisions

1. **Authentication & Custom Claims:**
   - Synthetic email identities: `<name>+<suffix>@sistec.com` (Student) and `<name>+<suffix>@tg.com` (TG).
   - Roles (`HOD`, `TG`, `STUDENT`), `accountStatus`, and `mustChangePassword` enforced via custom claims and checked in Cloud Functions middleware.
2. **Transactional Request Lock:**
   - Dedicated collection `studentRequestLocks/{uid}` maintains current unresolved request reference.
   - Any attempt to submit a request runs within a Firestore transaction; fails if a lock document exists and is unresolved.
3. **Server-Controlled 30-Minute Expiry:**
   - Expiry is calculated server-side during HOD approval: `expiresAt = hodApprovedAt + (30 * 60 * 1000)`.
   - The client renders a reverse countdown from `expiresAt`, but the backend verifies server timestamp against `expiresAt` for all authoritative decisions.
4. **Visual Guard Verification Model:**
   - Guard visually checks student face against registered camera photograph and inspects active green pass with live reverse countdown.
   - No QR codes or barcode scanners in scope.
5. **Private Media Handling:**
   - Student camera photos stored at `students/{uid}/profile_photo.jpg`.
   - Storage Security Rules prevent public access, allow read only to authenticated owner, assigned TG, and HOD.

# Moldins ERP - Backend API

Production-ready backend API service for Moldins ERP, built with Node.js, Express, TypeScript, and Prisma ORM (MySQL).

## Tech Stack
- **Runtime:** Node.js (v18+)
- **Language:** TypeScript
- **Framework:** Express.js
- **ORM:** Prisma
- **Database:** MySQL 8.0+
- **Authentication:** JWT & Bcrypt

## Getting Started

### 1. Installation
```bash
npm install
```

### 2. Environment Variables
Copy `.env.example` to `.env` and fill in your database credentials:
```bash
cp .env.example .env
```

Configuration parameters:
```env
DB_HOST=localhost
DB_PORT=3306
DB_NAME=moldins_erp
DB_USER=your_db_user
DB_PASSWORD=your_db_password
DATABASE_URL="mysql://your_db_user:your_db_password@localhost:3306/moldins_erp"
JWT_SECRET=your_super_secret_jwt_key_here_min_32_chars
PORT=5000
NODE_ENV=production
CLIENT_URL=https://your-frontend-domain.com
```

### 3. Prisma Setup
Generate Prisma Client:
```bash
npm run prisma:generate
```

### 4. Build & Run
Development mode:
```bash
npm run dev
```

Production build & start:
```bash
npm run build
npm start
```

## Production Deployment (PM2)
```bash
npm run build
pm2 start dist/index.js --name "moldins-api"
```

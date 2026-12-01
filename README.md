# Nepali Cinema Booking System - Backend

Production-grade backend API for a Nepali cinema ticket booking platform built with MERN stack following Clean Architecture principles.

## 🏗️ Architecture

This project follows **Clean Architecture** with clear separation of concerns:

```
src/
├── config/           # Configuration files (database, env variables)
├── models/           # Mongoose schemas
├── repositories/     # Data access layer (Database operations)
├── services/         # Business logic layer
├── controllers/      # Request/Response handling
├── routes/           # API route definitions
├── middlewares/      # Express middlewares (auth, validation, error handling)
├── utils/            # Utility functions and helpers
└── server.js         # Application entry point
```

## 🎯 Design Principles

- **Clean Architecture**: Separation of concerns across layers
- **SOLID Principles**: Maintainable and scalable code
- **Repository Pattern**: Abstraction of data access
- **Dependency Injection**: Loose coupling between components
- **Single Responsibility**: Each module has one clear purpose

## 📦 Tech Stack

- **Runtime**: Node.js 24+ (26 LTS recommended, see `.nvmrc`)
- **Framework**: Express.js
- **Database**: MongoDB with Mongoose ODM
- **Validation**: Joi
- **Security**: Helmet, CORS, Rate Limiting
- **Authentication**: JWT access + rotating refresh tokens (see docs/AUTH_API.md)

## 🚀 Getting Started

### Prerequisites

- Node.js >= 24 (26 LTS recommended)
- MongoDB running locally or remote connection string
- npm or yarn package manager

### Installation

1. **Clone the repository**
   ```bash
   git clone <repository-url>
   cd movieticket
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```

3. **Configure environment variables**
   ```bash
   cp .env.example .env
   ```
   Edit `.env` and configure your settings:
   - `MONGODB_URI`: Your MongoDB connection string. MongoDB must run as a **replica set** (Atlas does; locally start `mongod --replSet rs0` once with `rs.initiate()`), because show scheduling and payments use transactions
   - `JWT_SECRET`, `JWT_REFRESH_SECRET` and `TICKET_SECRET`: three different strong secrets (access tokens, refresh tokens, ticket QR codes)
   - `MAIL_TRANSPORT`/`SMTP_*` and `CLIENT_URL` for verification and password-reset emails
   - Other configurations as needed

4. **Start the server**

   **Development mode** (with auto-reload):
   ```bash
   npm run dev
   ```

   **Production mode**:
   ```bash
   npm start
   ```

5. **Verify installation**

   Visit http://localhost:5000/health to verify the server is running.

## 📁 Project Structure

### Layers Explained

#### 1. **Models** (`src/models/`)
- Define Mongoose schemas
- Database structure and constraints
- Virtual fields, indexes, and hooks

#### 2. **Repositories** (`src/repositories/`)
- Data access layer
- All database operations (CRUD)
- Extends `BaseRepository` for common operations
- Hides database implementation details

#### 3. **Services** (`src/services/`)
- Business logic layer
- Orchestrates data flow between repositories
- Implements business rules and validations
- No direct database access

#### 4. **Controllers** (`src/controllers/`)
- HTTP request/response handling
- Input validation
- Calls services for business logic
- Formats responses

#### 5. **Routes** (`src/routes/`)
- API endpoint definitions
- Route-level middleware application
- Groups related endpoints

#### 6. **Middlewares** (`src/middlewares/`)
- Request preprocessing
- Authentication/Authorization
- Validation
- Error handling

## 🔧 Available Scripts

```bash
npm run dev      # Start development server with node --watch
npm start        # Start production server
npm test         # Run Jest tests (in-memory MongoDB, no setup needed)
npm run lint     # Run ESLint
```

## 🛡️ Security Features

- **Helmet**: Sets security HTTP headers
- **CORS**: Configurable cross-origin resource sharing
- **Rate Limiting**: Prevents brute force attacks
- **Input Validation**: Joi schemas for all inputs
- **Error Handling**: No sensitive data leaked in errors

## 🗃️ Database Models

Complete MongoDB schemas implemented with production-ready features:

- ✅ **User** - Multi-role support (customer, admin, cinema_manager), session management
- ✅ **Movie** - Bilingual support, Nepali classification system, full-text search
- ✅ **Cinema** - Geospatial queries, Nepal cities/provinces, facility tracking
- ✅ **Hall** - Flexible seat layouts, multiple seat types, dynamic pricing
- ✅ **Show** - Real-time seat availability, atomic locking for concurrency
- ✅ **Booking** - Historical data preservation, QR codes, cancellation handling
- ✅ **Payment** - Multi-gateway support (eSewa, Khalti), refund management

📖 **See [Database Design Documentation](docs/DATABASE_DESIGN.md)** for detailed schema design and relationships.

## 🎬 Upcoming Features

The following modules will be implemented:

- ✅ Backend scaffold
- ✅ Database schema design
- ✅ Authentication & Authorization (JWT)
- ✅ User Management (admin, audit log)
- ⏳ Movie Management
- ⏳ Cinema/Theater Management
- ⏳ Showtime Scheduling
- ⏳ Seat Selection System
- ⏳ Booking Management
- ⏳ Payment Integration (eSewa/Khalti)
- ⏳ Admin Dashboard APIs

## 📝 API Documentation

API documentation will be available at `/api/v1` once features are implemented.

### Current Endpoints

- `GET /health` - Health check
- `GET /api/v1` - API information

## 🤝 Contributing

This is a production-grade project following industry best practices:

1. Follow the existing architecture
2. Maintain separation of concerns
3. Write clean, documented code
4. Test your changes
5. Follow SOLID principles

## 📄 License

Private project for Nepali Cinema Booking System

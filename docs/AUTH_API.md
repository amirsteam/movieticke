# Authentication API Documentation

## Overview

Complete JWT-based authentication system with role-based access control (RBAC).

**Base URL:** `http://localhost:5000/api/v1`

---

## 🔐 Security Features

- ✅ **JWT Tokens**: Access token (15min) + Refresh token (7 days)
- ✅ **Password Hashing**: bcrypt with cost factor 12
- ✅ **Account Locking**: 5 failed attempts → 2 hours lock
- ✅ **Rate Limiting**: 5 login attempts per 15 minutes
- ✅ **Role-Based Access**: customer, admin, cinema_manager
- ✅ **Token Refresh**: Seamless token renewal
- ✅ **Multi-Device Logout**: Invalidate all sessions

---

## 📋 Table of Contents

1. [Authentication Endpoints](#authentication-endpoints)
2. [Protected Endpoints](#protected-endpoints)
3. [Admin Endpoints](#admin-endpoints)
4. [Error Responses](#error-responses)
5. [Testing Guide](#testing-guide)

---

## Authentication Endpoints

### 1. Register User

Create a new user account.

**Endpoint:** `POST /auth/register`

**Access:** Public

**Request Body:**
```json
{
  "firstName": "Ram",
  "lastName": "Bahadur",
  "email": "ram@example.com",
  "phone": "9841234567",
  "password": "Password123",
  "confirmPassword": "Password123",
  "preferredLanguage": "ne"
}
```

**Validation Rules:**
- `firstName`: 2-50 characters, required
- `lastName`: 2-50 characters, required
- `email`: Valid email, unique, required
- `phone`: Nepali format `(98|97)XXXXXXXX`, unique, required
- `password`: Min 8 chars, uppercase, lowercase, number, required
- `confirmPassword`: Must match password
- `preferredLanguage`: "en" or "ne", default "ne"

**Success Response (201):**
```json
{
  "success": true,
  "message": "Registration successful",
  "data": {
    "user": {
      "_id": "65a1b2c3d4e5f6g7h8i9j0k1",
      "firstName": "Ram",
      "lastName": "Bahadur",
      "email": "ram@example.com",
      "phone": "9841234567",
      "role": "customer",
      "isActive": true,
      "isEmailVerified": false,
      "isPhoneVerified": false,
      "preferredLanguage": "ne",
      "createdAt": "2026-01-19T10:30:00.000Z"
    },
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
  }
}
```

**Error Responses:**
- `409 Conflict`: Email or phone already registered
- `422 Validation Error`: Invalid input data

---

### 2. Login

Authenticate user and receive tokens.

**Endpoint:** `POST /auth/login`

**Access:** Public (Rate limited: 5 requests/15min)

**Request Body:**
```json
{
  "emailOrPhone": "ram@example.com",
  "password": "Password123"
}
```

**Alternative (Phone Login):**
```json
{
  "emailOrPhone": "9841234567",
  "password": "Password123"
}
```

**Success Response (200):**
```json
{
  "success": true,
  "message": "Login successful",
  "data": {
    "user": {
      "_id": "65a1b2c3d4e5f6g7h8i9j0k1",
      "firstName": "Ram",
      "lastName": "Bahadur",
      "email": "ram@example.com",
      "phone": "9841234567",
      "role": "customer",
      "lastLogin": "2026-01-19T10:35:00.000Z"
    },
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
  }
}
```

**Error Responses:**
- `401 Unauthorized`: Invalid credentials
- `401 Unauthorized`: Account locked (after 5 failed attempts)
- `401 Unauthorized`: Account deactivated
- `429 Too Many Requests`: Rate limit exceeded

---

### 3. Refresh Token

Obtain new access token using refresh token.

**Endpoint:** `POST /auth/refresh-token`

**Access:** Public

**Request Body:**
```json
{
  "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
}
```

**Success Response (200):**
```json
{
  "success": true,
  "message": "Token refreshed successfully",
  "data": {
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
  }
}
```

**Error Responses:**
- `401 Unauthorized`: Invalid or expired refresh token

---

## Protected Endpoints

All protected endpoints require `Authorization` header:
```
Authorization: Bearer <accessToken>
```

### 4. Get Current User

Retrieve authenticated user's profile.

**Endpoint:** `GET /auth/me`

**Access:** Private

**Headers:**
```
Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...
```

**Success Response (200):**
```json
{
  "success": true,
  "message": "User profile retrieved successfully",
  "data": {
    "user": {
      "_id": "65a1b2c3d4e5f6g7h8i9j0k1",
      "firstName": "Ram",
      "lastName": "Bahadur",
      "fullName": "Ram Bahadur",
      "email": "ram@example.com",
      "phone": "9841234567",
      "role": "customer",
      "isActive": true,
      "isEmailVerified": false,
      "preferredLanguage": "ne",
      "preferredCinemas": [],
      "lastLogin": "2026-01-19T10:35:00.000Z",
      "createdAt": "2026-01-19T10:30:00.000Z"
    }
  }
}
```

---

### 5. Update Profile

Update user profile information.

**Endpoint:** `PATCH /auth/me`

**Access:** Private

**Request Body:**
```json
{
  "firstName": "Ram Kumar",
  "dateOfBirth": "1995-05-15",
  "gender": "male",
  "preferredLanguage": "en"
}
```

**Allowed Fields:**
- `firstName`, `lastName`
- `dateOfBirth`, `gender`
- `avatar` (URL)
- `preferredLanguage`
- `preferredCinemas` (array of cinema IDs)

**Success Response (200):**
```json
{
  "success": true,
  "message": "Profile updated successfully",
  "data": {
    "user": {
      "_id": "65a1b2c3d4e5f6g7h8i9j0k1",
      "firstName": "Ram Kumar",
      "gender": "male",
      "dateOfBirth": "1995-05-15T00:00:00.000Z"
    }
  }
}
```

---

### 6. Change Password

Change user password.

**Endpoint:** `PATCH /auth/change-password`

**Access:** Private

**Request Body:**
```json
{
  "currentPassword": "Password123",
  "newPassword": "NewPassword456",
  "confirmNewPassword": "NewPassword456"
}
```

**Success Response (200):**
```json
{
  "success": true,
  "message": "Password changed successfully. Please log in again with your new password.",
  "data": null
}
```

**Note:** All sessions are invalidated after password change. User must log in again.

---

### 7. Logout

Invalidate refresh token.

**Endpoint:** `POST /auth/logout`

**Access:** Private

**Request Body:**
```json
{
  "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
}
```

**Success Response (200):**
```json
{
  "success": true,
  "message": "Logout successful",
  "data": null
}
```

---

### 8. Logout All Devices

Invalidate all refresh tokens.

**Endpoint:** `POST /auth/logout-all`

**Access:** Private

**Success Response (200):**
```json
{
  "success": true,
  "message": "Logged out from all devices",
  "data": null
}
```

---

## Admin Endpoints

All admin endpoints require `admin` role.

**Base Path:** `/api/v1/admin`

### 9. Admin Dashboard

Get system statistics.

**Endpoint:** `GET /admin/dashboard`

**Access:** Private (Admin only)

**Success Response (200):**
```json
{
  "success": true,
  "message": "Admin dashboard data retrieved successfully",
  "data": {
    "statistics": [
      { "_id": "customer", "count": 1250, "active": 1180 },
      { "_id": "admin", "count": 5, "active": 5 },
      { "_id": "cinema_manager", "count": 15, "active": 14 }
    ],
    "message": "Welcome to the admin dashboard"
  }
}
```

---

### 10. Get All Users

List all users with pagination.

**Endpoint:** `GET /admin/users`

**Access:** Private (Admin only)

**Query Parameters:**
- `page`: Page number (default: 1)
- `limit`: Items per page (default: 10)
- `role`: Filter by role (customer, admin, cinema_manager)
- `isActive`: Filter by status (true, false)

**Example:**
```
GET /admin/users?page=1&limit=20&role=customer&isActive=true
```

**Success Response (200):**
```json
{
  "success": true,
  "message": "Users retrieved successfully",
  "data": {
    "data": [
      {
        "_id": "65a1b2c3d4e5f6g7h8i9j0k1",
        "firstName": "Ram",
        "lastName": "Bahadur",
        "email": "ram@example.com",
        "phone": "9841234567",
        "role": "customer",
        "isActive": true,
        "createdAt": "2026-01-19T10:30:00.000Z"
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 1250,
      "totalPages": 63,
      "hasNextPage": true,
      "hasPrevPage": false
    }
  }
}
```

---

### 11. Deactivate User

Deactivate a user account.

**Endpoint:** `PATCH /admin/users/:id/deactivate`

**Access:** Private (Admin only)

**Success Response (200):**
```json
{
  "success": true,
  "message": "User account deactivated successfully",
  "data": {
    "user": {
      "_id": "65a1b2c3d4e5f6g7h8i9j0k1",
      "isActive": false
    }
  }
}
```

---

### 12. Activate User

Activate a deactivated user account.

**Endpoint:** `PATCH /admin/users/:id/activate`

**Access:** Private (Admin only)

**Success Response (200):**
```json
{
  "success": true,
  "message": "User account activated successfully",
  "data": {
    "user": {
      "_id": "65a1b2c3d4e5f6g7h8i9j0k1",
      "isActive": true
    }
  }
}
```

---

## Error Responses

### Standard Error Format

```json
{
  "status": "fail",
  "message": "Error message here",
  "errors": [
    {
      "field": "email",
      "message": "Email is required"
    }
  ]
}
```

### Common HTTP Status Codes

| Code | Meaning | Example |
|------|---------|---------|
| 400 | Bad Request | Missing required fields |
| 401 | Unauthorized | Invalid token or credentials |
| 403 | Forbidden | Insufficient permissions |
| 404 | Not Found | Resource doesn't exist |
| 409 | Conflict | Email/phone already exists |
| 422 | Validation Error | Invalid input data |
| 429 | Too Many Requests | Rate limit exceeded |
| 500 | Internal Server Error | Server error |

---

## Testing Guide

### Using cURL

#### 1. Register
```bash
curl -X POST http://localhost:5000/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{
    "firstName": "Ram",
    "lastName": "Bahadur",
    "email": "ram@example.com",
    "phone": "9841234567",
    "password": "Password123",
    "confirmPassword": "Password123"
  }'
```

#### 2. Login
```bash
curl -X POST http://localhost:5000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{
    "emailOrPhone": "ram@example.com",
    "password": "Password123"
  }'
```

#### 3. Get Profile (Protected)
```bash
curl -X GET http://localhost:5000/api/v1/auth/me \
  -H "Authorization: Bearer YOUR_ACCESS_TOKEN"
```

#### 4. Admin Dashboard (Admin Only)
```bash
curl -X GET http://localhost:5000/api/v1/admin/dashboard \
  -H "Authorization: Bearer ADMIN_ACCESS_TOKEN"
```

---

### Using Postman

1. **Create Environment**
   - Variable: `baseUrl` = `http://localhost:5000/api/v1`
   - Variable: `accessToken` = (empty, will be set after login)

2. **Register**
   - Method: POST
   - URL: `{{baseUrl}}/auth/register`
   - Body: raw JSON (see request body above)

3. **Login**
   - Method: POST
   - URL: `{{baseUrl}}/auth/login`
   - Body: raw JSON
   - Tests: Save `accessToken` to environment
   ```javascript
   const response = pm.response.json();
   pm.environment.set("accessToken", response.data.accessToken);
   ```

4. **Protected Requests**
   - Authorization: Bearer Token
   - Token: `{{accessToken}}`

---

## Token Management

### Access Token
- **Lifetime**: 15 minutes
- **Storage**: Memory (not localStorage for XSS protection)
- **Usage**: Include in `Authorization` header for all API requests

### Refresh Token
- **Lifetime**: 7 days
- **Storage**: HttpOnly cookie (recommended) or secure storage
- **Usage**: Request new access token when expired

### Token Refresh Flow
```
1. API request with access token
2. Server returns 401 (Token expired)
3. Client calls /auth/refresh-token with refresh token
4. Server returns new access + refresh tokens
5. Retry original API request with new access token
```

---

## Role-Based Access Control

| Role | Permissions |
|------|-------------|
| **customer** | - View movies, cinemas, shows<br>- Create bookings<br>- Manage own profile<br>- View own bookings |
| **cinema_manager** | - All customer permissions<br>- Manage assigned cinema<br>- View cinema analytics |
| **admin** | - Full system access<br>- User management<br>- Content management<br>- System configuration |

---

## Security Best Practices

### Client-Side
1. **Never log tokens** in production
2. **Clear tokens** on logout
3. **Implement token refresh** before expiration
4. **Use HTTPS** in production
5. **Validate all inputs** before sending

### Server-Side (Implemented)
1. ✅ Password hashing (bcrypt, cost 12)
2. ✅ JWT expiration (access 15min, refresh 7d)
3. ✅ Rate limiting (5 attempts/15min)
4. ✅ Account locking (5 failed attempts)
5. ✅ Input validation (Joi schemas)
6. ✅ CORS protection
7. ✅ Helmet security headers

---

## Quick Test Script

```bash
#!/bin/bash

BASE_URL="http://localhost:5000/api/v1"

# 1. Register
echo "1. Registering user..."
REGISTER_RESPONSE=$(curl -s -X POST $BASE_URL/auth/register \
  -H "Content-Type: application/json" \
  -d '{
    "firstName": "Test",
    "lastName": "User",
    "email": "test@example.com",
    "phone": "9841234567",
    "password": "Password123",
    "confirmPassword": "Password123"
  }')

echo $REGISTER_RESPONSE | jq

# 2. Login
echo -e "\n2. Logging in..."
LOGIN_RESPONSE=$(curl -s -X POST $BASE_URL/auth/login \
  -H "Content-Type: application/json" \
  -d '{
    "emailOrPhone": "test@example.com",
    "password": "Password123"
  }')

TOKEN=$(echo $LOGIN_RESPONSE | jq -r '.data.accessToken')
echo "Access Token: $TOKEN"

# 3. Get Profile
echo -e "\n3. Getting profile..."
curl -s -X GET $BASE_URL/auth/me \
  -H "Authorization: Bearer $TOKEN" | jq

# 4. Try admin endpoint (should fail for customer)
echo -e "\n4. Trying admin endpoint (should fail)..."
curl -s -X GET $BASE_URL/admin/dashboard \
  -H "Authorization: Bearer $TOKEN" | jq
```

---

**Need help?** Check the main [README.md](../README.md) or [DATABASE_DESIGN.md](./DATABASE_DESIGN.md)

const Joi = require('joi');
const { validate, commonSchemas } = require('../middlewares/validator');

/**
 * Authentication Validation Schemas
 */

/**
 * Register validation schema
 */
const registerSchema = Joi.object({
  firstName: Joi.string()
    .trim()
    .min(2)
    .max(50)
    .required()
    .messages({
      'string.empty': 'First name is required',
      'string.min': 'First name must be at least 2 characters',
      'string.max': 'First name cannot exceed 50 characters',
    }),

  lastName: Joi.string()
    .trim()
    .min(2)
    .max(50)
    .required()
    .messages({
      'string.empty': 'Last name is required',
      'string.min': 'Last name must be at least 2 characters',
      'string.max': 'Last name cannot exceed 50 characters',
    }),

  email: commonSchemas.email.required().messages({
    'string.empty': 'Email is required',
    'string.email': 'Please provide a valid email address',
  }),

  phone: commonSchemas.phoneNepali.required().messages({
    'string.empty': 'Phone number is required',
    'string.pattern.base': 'Please provide a valid Nepali phone number (e.g., 9841234567)',
  }),

  password: commonSchemas.password.required().messages({
    'string.empty': 'Password is required',
    'string.min': 'Password must be at least 8 characters',
    'string.pattern.base': 'Password must contain at least one uppercase letter, one lowercase letter, and one number',
  }),

  confirmPassword: Joi.string()
    .valid(Joi.ref('password'))
    .required()
    .messages({
      'any.only': 'Passwords do not match',
      'string.empty': 'Please confirm your password',
    }),

  preferredLanguage: Joi.string()
    .valid('en', 'ne')
    .default('ne'),

  role: Joi.string()
    .valid('customer')
    .default('customer'),
    // Only allow customer registration from public endpoint
    // Admin/cinema_manager should be created by admins only
});

/**
 * Login validation schema
 */
const loginSchema = Joi.object({
  emailOrPhone: Joi.string()
    .required()
    .messages({
      'string.empty': 'Email or phone number is required',
    }),

  password: Joi.string()
    .required()
    .messages({
      'string.empty': 'Password is required',
    }),
});

/**
 * Refresh token validation schema
 */
const refreshTokenSchema = Joi.object({
  refreshToken: Joi.string()
    .required()
    .messages({
      'string.empty': 'Refresh token is required',
    }),
});

/**
 * Change password validation schema
 */
const changePasswordSchema = Joi.object({
  currentPassword: Joi.string()
    .required()
    .messages({
      'string.empty': 'Current password is required',
    }),

  newPassword: commonSchemas.password.required().messages({
    'string.empty': 'New password is required',
    'string.min': 'New password must be at least 8 characters',
    'string.pattern.base': 'New password must contain at least one uppercase letter, one lowercase letter, and one number',
  }),

  confirmNewPassword: Joi.string()
    .valid(Joi.ref('newPassword'))
    .required()
    .messages({
      'any.only': 'Passwords do not match',
      'string.empty': 'Please confirm your new password',
    }),
});

/**
 * Update profile validation schema
 */
const updateProfileSchema = Joi.object({
  firstName: Joi.string()
    .trim()
    .min(2)
    .max(50)
    .messages({
      'string.min': 'First name must be at least 2 characters',
      'string.max': 'First name cannot exceed 50 characters',
    }),

  lastName: Joi.string()
    .trim()
    .min(2)
    .max(50)
    .messages({
      'string.min': 'Last name must be at least 2 characters',
      'string.max': 'Last name cannot exceed 50 characters',
    }),

  dateOfBirth: commonSchemas.date.messages({
    'date.base': 'Please provide a valid date',
  }),

  gender: Joi.string()
    .valid('male', 'female', 'other', 'prefer_not_to_say')
    .messages({
      'any.only': 'Gender must be one of: male, female, other, prefer_not_to_say',
    }),

  avatar: commonSchemas.url.messages({
    'string.uri': 'Please provide a valid URL for avatar',
  }),

  preferredLanguage: Joi.string()
    .valid('en', 'ne')
    .messages({
      'any.only': 'Language must be either "en" or "ne"',
    }),

  preferredCinemas: Joi.array()
    .items(commonSchemas.objectId)
    .messages({
      'array.base': 'Preferred cinemas must be an array',
    }),
});

/**
 * Forgot password validation schema
 */
const forgotPasswordSchema = Joi.object({
  email: commonSchemas.email.required().messages({
    'string.empty': 'Email is required',
    'string.email': 'Please provide a valid email address',
  }),
});

/**
 * Reset password validation schema
 */
const resetPasswordSchema = Joi.object({
  password: commonSchemas.password.required().messages({
    'string.empty': 'Password is required',
    'string.min': 'Password must be at least 8 characters',
    'string.pattern.base': 'Password must contain at least one uppercase letter, one lowercase letter, and one number',
  }),

  confirmPassword: Joi.string()
    .valid(Joi.ref('password'))
    .required()
    .messages({
      'any.only': 'Passwords do not match',
      'string.empty': 'Please confirm your password',
    }),
});

/**
 * Logout validation schema
 */
const logoutSchema = Joi.object({
  refreshToken: Joi.string()
    .optional()
    .allow('')
    .messages({
      'string.base': 'Refresh token must be a string',
    }),
});

/**
 * One-time link token in the URL (base64url, from utils/crypto randomToken)
 */
const tokenParamSchema = Joi.object({
  token: Joi.string()
    .pattern(/^[A-Za-z0-9_-]{20,128}$/)
    .required()
    .messages({
      'string.pattern.base': 'Invalid or malformed link token',
    }),
});

// Export validation middleware
module.exports = {
  validateRegister: validate(registerSchema),
  validateLogin: validate(loginSchema),
  validateRefreshToken: validate(refreshTokenSchema),
  validateChangePassword: validate(changePasswordSchema),
  validateUpdateProfile: validate(updateProfileSchema),
  validateForgotPassword: validate(forgotPasswordSchema),
  validateResetPassword: validate(resetPasswordSchema),
  validateLogout: validate(logoutSchema),
  validateTokenParam: validate(tokenParamSchema, 'params'),
};

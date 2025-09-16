// ===== AYUSH DUAL CODING API SERVER =====
// Complete Express.js implementation with MongoDB integration

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const Redis = require('redis');
const axios = require('axios');
const { body, query, validationResult } = require('express-validator');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// ===== MIDDLEWARE SETUP =====
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1000, // limit each IP to 1000 requests per windowMs
  message: {
    error: 'Too many requests from this IP, please try again later.',
    limit: 1000,
    window: '15 minutes'
  }
});
app.use('/api/', limiter);

// ===== DATABASE CONNECTIONS =====

// MongoDB connection
mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/ayush_terminology', {
  useNewUrlParser: true,
  useUnifiedTopology: true,
});

// Redis connection for caching
const redisClient = Redis.createClient(process.env.REDIS_URL || 'redis://localhost:6379');
redisClient.on('error', (err) => console.log('Redis Client Error', err));
redisClient.connect();

// ===== MONGODB SCHEMAS =====

const termSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  inputTerm: { type: String, required: true, index: true },
  type: { type: String, required: true, enum: ['Diagnosis', 'Procedure', 'Symptom', 'Lab', 'Observation'] },
  system: { type: String, required: true },
  localCode: { type: String, index: true },
  localSystem: { type: String },
  international: {
    icd11Biomed: { type: String },
    icd11TM2: { type: String },
    icd11TM2Procedure: { type: String },
    snomed: { type: String },
    loinc: { type: String }
  },
  synonyms: [{ type: String }],
  definition: { type: String },
  language: { type: String, default: 'en' },
  packageRate: { type: Number },
  duration: { type: String },
  preAuth: { type: String },
  unit: { type: String },
  fhirValueType: { type: String },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

// Create text indexes for search
termSchema.index({ 
  inputTerm: 'text', 
  synonyms: 'text', 
  definition: 'text',
  localCode: 'text'
});

const Term = mongoose.model('Term', termSchema);

const auditSchema = new mongoose.Schema({
  endpoint: { type: String, required: true },
  method: { type: String, required: true },
  clientId: { type: String },
  requestData: { type: Object },
  responseData: { type: Object },
  statusCode: { type: Number },
  timestamp: { type: Date, default: Date.now },
  ipAddress: { type: String },
  userAgent: { type: String }
});

const AuditLog = mongoose.model('AuditLog', auditSchema);

// ===== UTILITY FUNCTIONS =====

// Audit logging middleware
const auditLog = async (req, res, next) => {
  const originalSend = res.send;
  let responseData;

  res.send = function(data) {
    responseData = data;
    originalSend.call(this, data);
  };

  res.on('finish', async () => {
    try {
      await AuditLog.create({
        endpoint: req.path,
        method: req.method,
        clientId: req.headers['x-api-key'] || 'anonymous',
        requestData: req.body,
        responseData: typeof responseData === 'string' ? JSON.parse(responseData) : responseData,
        statusCode: res.statusCode,
        ipAddress: req.ip,
        userAgent: req.get('User-Agent')
      });
    } catch (error) {
      console.error('Audit logging error:', error);
    }
  });

  next();
};

// API Key authentication
const authenticateApiKey = (req, res, next) => {
  const apiKey = req.headers['x-api-key'];
  
  if (!apiKey) {
    return res.status(401).json({
      error: 'API key required',
      message: 'Please provide X-API-Key header'
    });
  }

  // In production, validate against database of authorized keys
  const validKeys = process.env.API_KEYS
  ? process.env.API_KEYS.split(',').map(k => k.trim())
  : ['demo-key-123'];

if (!validKeys.includes(apiKey)) {
  return res.status(401).json({
    error: 'Invalid API key',
    message: 'Unauthorized access'
  });
}

req.clientId = apiKey;
next();
}

// Cache helper functions
const getCacheKey = (prefix, params) => {
  return `${prefix}:${JSON.stringify(params)}`;
};

const getFromCache = async (key) => {
  try {
    const cached = await redisClient.get(key);
    return cached ? JSON.parse(cached) : null;
  } catch (error) {
    console.error('Cache get error:', error);
    return null;
  }
};

const setCache = async (key, data, expiry = 3600) => {
  try {
    await redisClient.setEx(key, expiry, JSON.stringify(data));
  } catch (error) {
    console.error('Cache set error:', error);
  }
};

// Fuzzy search helper
const fuzzySearch = (query, terms) => {
  const results = [];
  const queryLower = query.toLowerCase();

  for (const term of terms) {
    let score = 0;
    const termLower = term.inputTerm.toLowerCase();
    
    // Exact match
    if (termLower === queryLower) {
      score = 1.0;
    }
    // Starts with
    else if (termLower.startsWith(queryLower)) {
      score = 0.9;
    }
    // Contains
    else if (termLower.includes(queryLower)) {
      score = 0.7;
    }
    // Synonym match
    else if (term.synonyms && term.synonyms.some(syn => 
      syn.toLowerCase().includes(queryLower))) {
      score = 0.6;
    }

    if (score > 0) {
      results.push({ ...term._doc, confidence: score });
    }
  }

  return results.sort((a, b) => b.confidence - a.confidence);
};

// FHIR CodeableConcept generator
const generateFHIRCodeableConcept = (term) => {
  const coding = [];

  // Add local code
  if (term.localCode && term.localSystem) {
    coding.push({
      system: term.localSystem,
      code: term.localCode,
      display: term.inputTerm
    });
  }

  // Add international codes
  if (term.international) {
    if (term.international.icd11Biomed) {
      coding.push({
        system: "http://id.who.int/icd/release/11/mms",
        code: term.international.icd11Biomed,
        display: term.inputTerm
      });
    }

    if (term.international.icd11TM2) {
      coding.push({
        system: "http://id.who.int/icd/release/11/tm2",
        code: term.international.icd11TM2,
        display: term.inputTerm
      });
    }

    if (term.international.icd11TM2Procedure) {
      coding.push({
        system: "http://id.who.int/icd/release/11/tm2",
        code: term.international.icd11TM2Procedure,
        display: term.inputTerm
      });
    }

    if (term.international.snomed) {
      coding.push({
        system: "http://snomed.info/sct",
        code: term.international.snomed,
        display: term.inputTerm
      });
    }

    if (term.international.loinc) {
      coding.push({
        system: "http://loinc.org",
        code: term.international.loinc,
        display: term.inputTerm
      });
    }
  }

  return {
    coding: coding,
    text: term.inputTerm
  };
};

// ===== API ENDPOINTS =====

// Health check
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    version: '1.0.0',
    database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    redis: redisClient.isReady ? 'connected' : 'disconnected'
  });
});

// API documentation endpoint
app.get('/api/v1', (req, res) => {
  res.json({
    name: 'AYUSH Dual Coding Terminology API',
    version: '1.0.0',
    description: 'FHIR R4-compliant terminology microservice for dual coding of AYUSH diagnoses & procedures',
    endpoints: {
      'GET /api/v1/autocomplete': 'Autocomplete suggestions for terms',
      'GET /api/v1/search': 'Search terms with pagination',
      'POST /api/v1/map': 'Map terms to dual codes',
      'POST /api/v1/fhir/bundle/process': 'Process FHIR Bundle with dual coding',
      'POST /api/v1/bulk/map': 'Bulk mapping operations',
      'GET /api/v1/codesystems': 'Get available code systems',
      'POST /api/v1/cache/refresh': 'Refresh ICD-11 cache'
    },
    authentication: 'API Key required in X-API-Key header'
  });
});

// 1. AUTOCOMPLETE ENDPOINT
app.get('/api/v1/autocomplete', 
  authenticateApiKey,
  auditLog,
  [
    query('term').notEmpty().withMessage('Term parameter is required'),
    query('type').optional().isIn(['Diagnosis', 'Procedure', 'Symptom', 'Lab', 'Observation']),
    query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be 1-100')
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          error: 'Validation error',
          details: errors.array()
        });
      }

      const { term, type, limit = 10 } = req.query;
      
      // Check cache first
      const cacheKey = getCacheKey('autocomplete', { term, type, limit });
      const cached = await getFromCache(cacheKey);
      if (cached) {
        return res.json(cached);
      }

      // Build query
      const query = {
        $or: [
          { inputTerm: new RegExp(term, 'i') },
          { synonyms: new RegExp(term, 'i') },
          { localCode: new RegExp(term, 'i') }
        ]
      };

      if (type) {
        query.type = type;
      }

      const results = await Term.find(query)
        .limit(parseInt(limit))
        .lean();

      const response = {
        results: fuzzySearch(term, results).slice(0, limit),
        total: results.length,
        hasMore: results.length === parseInt(limit)
      };

      // Cache for 1 hour
      await setCache(cacheKey, response, 3600);

      res.json(response);
    } catch (error) {
      console.error('Autocomplete error:', error);
      res.status(500).json({
        error: 'Internal server error',
        message: 'Failed to fetch autocomplete suggestions'
      });
    }
  }
);

// 2. SEARCH ENDPOINT
app.get('/api/v1/search',
  authenticateApiKey,
  auditLog,
  [
    query('query').notEmpty().withMessage('Query parameter is required'),
    query('limit').optional().isInt({ min: 1, max: 100 }),
    query('offset').optional().isInt({ min: 0 })
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          error: 'Validation error',
          details: errors.array()
        });
      }

      const { query: searchQuery, limit = 10, offset = 0, type, system } = req.query;

      const mongoQuery = {
        $text: { $search: searchQuery }
      };

      if (type) mongoQuery.type = type;
      if (system) mongoQuery.system = system;

      const results = await Term.find(mongoQuery, { score: { $meta: 'textScore' } })
        .sort({ score: { $meta: 'textScore' } })
        .limit(parseInt(limit))
        .skip(parseInt(offset))
        .lean();

      const total = await Term.countDocuments(mongoQuery);

      res.json({
        results,
        pagination: {
          total,
          limit: parseInt(limit),
          offset: parseInt(offset),
          hasMore: (parseInt(offset) + parseInt(limit)) < total
        }
      });
    } catch (error) {
      console.error('Search error:', error);
      res.status(500).json({
        error: 'Internal server error',
        message: 'Search operation failed'
      });
    }
  }
);

// 3. DUAL CODING MAPPER
app.post('/api/v1/map',
  authenticateApiKey,
  auditLog,
  [
    body('terms').isArray({ min: 1 }).withMessage('Terms array is required'),
    body('terms.*.text').notEmpty().withMessage('Term text is required'),
    body('terms.*.type').isIn(['Diagnosis', 'Procedure', 'Symptom', 'Lab', 'Observation'])
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          error: 'Validation error',
          details: errors.array()
        });
      }

      const { terms } = req.body;
      const mappings = [];

      for (const termRequest of terms) {
        // Try exact match first
        let term = await Term.findOne({
          inputTerm: new RegExp(`^${termRequest.text}$`, 'i'),
          type: termRequest.type
        }).lean();

        // Try fuzzy match if no exact match
        if (!term) {
          const fuzzyResults = await Term.find({
            $or: [
              { inputTerm: new RegExp(termRequest.text, 'i') },
              { synonyms: new RegExp(termRequest.text, 'i') }
            ],
            type: termRequest.type
          }).lean();

          if (fuzzyResults.length > 0) {
            term = fuzzySearch(termRequest.text, fuzzyResults)[0];
          }
        }

        if (term) {
          mappings.push({
            inputTerm: termRequest.text,
            matchedTerm: term.inputTerm,
            localCode: term.localCode,
            localSystem: term.localSystem,
            international: term.international,
            confidence: term.confidence || 1.0,
            fhirCodeableConcept: generateFHIRCodeableConcept(term)
          });
        } else {
          mappings.push({
            inputTerm: termRequest.text,
            matchedTerm: null,
            localCode: null,
            international: null,
            confidence: 0,
            error: 'No matching term found'
          });
        }
      }

      res.json({
        mappings,
        processedCount: terms.length,
        successfulMappings: mappings.filter(m => m.confidence > 0).length
      });
    } catch (error) {
      console.error('Mapping error:', error);
      res.status(500).json({
        error: 'Internal server error',
        message: 'Mapping operation failed'
      });
    }
  }
);

// 4. FHIR BUNDLE PROCESSING
app.post('/api/v1/fhir/bundle/process',
  authenticateApiKey,
  auditLog,
  [
    body('resourceType').equals('Bundle').withMessage('Must be a FHIR Bundle'),
    body('entry').isArray().withMessage('Bundle must contain entry array')
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          error: 'Validation error',
          details: errors.array()
        });
      }

      const bundle = req.body;
      const processedEntry = [];

      for (const entry of bundle.entry) {
        if (entry.resource) {
          const resource = entry.resource;
          
          // Process Condition resources (diagnoses)
          if (resource.resourceType === 'Condition' && resource.code && resource.code.text) {
            const term = await Term.findOne({
              $or: [
                { inputTerm: new RegExp(resource.code.text, 'i') },
                { synonyms: new RegExp(resource.code.text, 'i') }
              ],
              type: 'Diagnosis'
            }).lean();

            if (term) {
              resource.code = generateFHIRCodeableConcept(term);
            }
          }
          
          // Process Procedure resources
          if (resource.resourceType === 'Procedure' && resource.code && resource.code.text) {
            const term = await Term.findOne({
              $or: [
                { inputTerm: new RegExp(resource.code.text, 'i') },
                { synonyms: new RegExp(resource.code.text, 'i') }
              ],
              type: 'Procedure'
            }).lean();

            if (term) {
              resource.code = generateFHIRCodeableConcept(term);
            }
          }

          // Process Observation resources
          if (resource.resourceType === 'Observation' && resource.code && resource.code.text) {
            const term = await Term.findOne({
              $or: [
                { inputTerm: new RegExp(resource.code.text, 'i') },
                { synonyms: new RegExp(resource.code.text, 'i') }
              ],
              type: { $in: ['Symptom', 'Lab', 'Observation'] }
            }).lean();

            if (term) {
              resource.code = generateFHIRCodeableConcept(term);
            }
          }
        }

        processedEntry.push(entry);
      }

      const processedBundle = {
        ...bundle,
        entry: processedEntry,
        meta: {
          ...bundle.meta,
          lastUpdated: new Date().toISOString(),
          profile: ['http://ayush.gov.in/fhir/StructureDefinition/ayush-dual-coded-bundle']
        }
      };

      res.json(processedBundle);
    } catch (error) {
      console.error('FHIR Bundle processing error:', error);
      res.status(500).json({
        error: 'Internal server error',
        message: 'FHIR Bundle processing failed'
      });
    }
  }
);

// 5. BULK MAPPING
app.post('/api/v1/bulk/map',
  authenticateApiKey,
  auditLog,
  [
    body('terms').isArray({ min: 1, max: 1000 }).withMessage('Terms array required (max 1000)'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          error: 'Validation error',
          details: errors.array()
        });
      }

      const { terms } = req.body;
      const batchSize = 100;
      const results = [];

      // Process in batches
      for (let i = 0; i < terms.length; i += batchSize) {
        const batch = terms.slice(i, i + batchSize);
        const batchPromises = batch.map(async (termReq) => {
          const term = await Term.findOne({
            $or: [
              { inputTerm: new RegExp(termReq.text, 'i') },
              { synonyms: new RegExp(termReq.text, 'i') }
            ],
            ...(termReq.type && { type: termReq.type })
          }).lean();

          return {
            input: termReq.text,
            mapping: term ? {
              term: term.inputTerm,
              codes: term.international,
              fhir: generateFHIRCodeableConcept(term)
            } : null
          };
        });

        const batchResults = await Promise.all(batchPromises);
        results.push(...batchResults);
      }

      res.json({
        total: terms.length,
        processed: results.length,
        successful: results.filter(r => r.mapping).length,
        results
      });
    } catch (error) {
      console.error('Bulk mapping error:', error);
      res.status(500).json({
        error: 'Internal server error',
        message: 'Bulk mapping failed'
      });
    }
  }
);

// 6. CODE SYSTEMS
app.get('/api/v1/codesystems',
  authenticateApiKey,
  auditLog,
  async (req, res) => {
    try {
      const systems = await Term.aggregate([
        {
          $group: {
            _id: '$system',
            totalCodes: { $sum: 1 },
            types: { $addToSet: '$type' }
          }
        }
      ]);

      const codeSystems = {
        local: systems.filter(s => s._id !== 'Universal'),
        international: [
          {
            system: 'ICD-11 Biomedicine',
            url: 'http://id.who.int/icd/release/11/mms',
            description: 'WHO International Classification of Diseases 11th Revision'
          },
          {
            system: 'ICD-11 TM2',
            url: 'http://id.who.int/icd/release/11/tm2',
            description: 'WHO ICD-11 Traditional Medicine 2'
          },
          {
            system: 'SNOMED CT',
            url: 'http://snomed.info/sct',
            description: 'Systematized Nomenclature of Medicine Clinical Terms'
          },
          {
            system: 'LOINC',
            url: 'http://loinc.org',
            description: 'Logical Observation Identifiers Names and Codes'
          }
        ],
        statistics: systems
      };

      res.json(codeSystems);
    } catch (error) {
      console.error('Code systems error:', error);
      res.status(500).json({
        error: 'Internal server error',
        message: 'Failed to fetch code systems'
      });
    }
  }
);

// 7. CACHE REFRESH
app.post('/api/v1/cache/refresh',
  authenticateApiKey,
  auditLog,
  async (req, res) => {
    try {
      // Clear all cache
      await redisClient.flushAll();
      
      // Optionally refresh ICD-11 codes from WHO API
      // This would be implemented based on WHO API access

      res.json({
        message: 'Cache refreshed successfully',
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      console.error('Cache refresh error:', error);
      res.status(500).json({
        error: 'Internal server error',
        message: 'Cache refresh failed'
      });
    }
  }
);

// Error handling middleware
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({
    error: 'Internal server error',
    message: process.env.NODE_ENV === 'development' ? err.message : 'Something went wrong!'
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({
    error: 'Not found',
    message: `Route ${req.method} ${req.originalUrl} not found`
  });
});

// ===== DATA INITIALIZATION =====

// Function to load initial dataset
const loadInitialData = async () => {
  try {
    const count = await Term.countDocuments();
    if (count === 0) {
      console.log('Loading initial dataset...');
      
      // Load the dataset from the JSON file you created earlier
      const sampleData = [
        {
          id: "AYU_001",
          inputTerm: "Jvara",
          type: "Diagnosis",
          system: "Ayurveda",
          localCode: "NAMASTE_N0001",
          localSystem: "http://namaste.ayush.gov.in/codes",
          international: {
            icd11Biomed: "AA00.1",
            icd11TM2: "SD11"
          },
          synonyms: ["Fever", "Jwara", "Pyrexia"],
          definition: "Elevated body temperature due to imbalanced agni (digestive fire)",
        },
        // Add more sample data here or load from file
      ];

      await Term.insertMany(sampleData);
      console.log(`Loaded ${sampleData.length} initial terms`);
    }
  } catch (error) {
    console.error('Error loading initial data:', error);
  }
};

// ===== SERVER STARTUP =====

const startServer = async () => {
  try {
    await loadInitialData();
    
    app.listen(PORT, () => {
      console.log(`🚀 AYUSH Dual Coding API Server running on port ${PORT}`);
      console.log(`📖 API Documentation: http://localhost:${PORT}/api/v1`);
      console.log(`❤️  Health Check: http://localhost:${PORT}/health`);
      console.log('🔧 Environment:', process.env.NODE_ENV || 'development');
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
};

// Handle graceful shutdown
process.on('SIGTERM', async () => {
  console.log('Received SIGTERM, shutting down gracefully');
  await mongoose.connection.close();
  await redisClient.quit();
  process.exit(0);
});

// Start the server
startServer();

module.exports = app;
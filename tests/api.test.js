
// ===== tests/api.test.js =====
// Basic API tests using Jest and Supertest

const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../server');

describe('AYUSH Dual Coding API', () => {
  const apiKey = 'demo-key-123';

  beforeAll(async () => {
    // Connect to test database
    const url = process.env.MONGODB_TEST_URI || 'mongodb://localhost:27017/ayush_test';
    await mongoose.connect(url);
  });

  afterAll(async () => {
    await mongoose.connection.close();
  });

  describe('GET /health', () => {
    it('should return health status', async () => {
      const res = await request(app)
        .get('/health')
        .expect(200);

      expect(res.body.status).toBe('healthy');
      expect(res.body).toHaveProperty('timestamp');
    });
  });

  describe('GET /api/v1', () => {
    it('should return API documentation', async () => {
      const res = await request(app)
        .get('/api/v1')
        .set('X-API-Key', apiKey)
        .expect(200);

      expect(res.body.name).toBe('AYUSH Dual Coding Terminology API');
      expect(res.body).toHaveProperty('endpoints');
    });
  });

  describe('GET /api/v1/autocomplete', () => {
    it('should require API key', async () => {
      await request(app)
        .get('/api/v1/autocomplete?term=fever')
        .expect(401);
    });

    it('should return autocomplete suggestions', async () => {
      const res = await request(app)
        .get('/api/v1/autocomplete?term=fever&limit=5')
        .set('X-API-Key', apiKey)
        .expect(200);

      expect(res.body).toHaveProperty('results');
      expect(res.body).toHaveProperty('total');
      expect(Array.isArray(res.body.results)).toBe(true);
    });
  });

  describe('POST /api/v1/map', () => {
    it('should map terms to dual codes', async () => {
      const requestBody = {
        terms: [
          { text: 'Jvara', type: 'Diagnosis' },
          { text: 'fever', type: 'Symptom' }
        ]
      };

      const res = await request(app)
        .post('/api/v1/map')
        .set('X-API-Key', apiKey)
        .send(requestBody)
        .expect(200);

      expect(res.body).toHaveProperty('mappings');
      expect(res.body.mappings).toHaveLength(2);
      expect(res.body).toHaveProperty('processedCount', 2);
    });

    it('should validate request body', async () => {
      const invalidBody = {
        terms: 'invalid'
      };

      await request(app)
        .post('/api/v1/map')
        .set('X-API-Key', apiKey)
        .send(invalidBody)
        .expect(400);
    });
  });

  describe('GET /api/v1/codesystems', () => {
    it('should return available code systems', async () => {
      const res = await request(app)
        .get('/api/v1/codesystems')
        .set('X-API-Key', apiKey)
        .expect(200);

      expect(res.body).toHaveProperty('local');
      expect(res.body).toHaveProperty('international');
      expect(res.body).toHaveProperty('statistics');
    });
  });
});

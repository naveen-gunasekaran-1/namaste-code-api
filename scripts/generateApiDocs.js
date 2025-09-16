
const fs = require('fs').promises;
const path = require('path');

const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'AYUSH Dual Coding Terminology API',
    version: '1.0.0',
    description: 'FHIR R4-compliant terminology microservice for dual coding of AYUSH diagnoses & procedures with ICD-11, SNOMED CT, and LOINC',
    contact: {
      name: 'API Support',
      email: 'support@ayush-api.gov.in'
    },
    license: {
      name: 'MIT',
      url: 'https://opensource.org/licenses/MIT'
    }
  },
  servers: [
    {
      url: 'http://localhost:3000/api/v1',
      description: 'Development server'
    },
    {
      url: 'https://api.ayush.gov.in/terminology/v1',
      description: 'Production server'
    }
  ],
  security: [
    {
      ApiKeyAuth: []
    }
  ],
  components: {
    securitySchemes: {
      ApiKeyAuth: {
        type: 'apiKey',
        in: 'header',
        name: 'X-API-Key'
      }
    },
    schemas: {
      Term: {
        type: 'object',
        properties: {
          inputTerm: { type: 'string', example: 'Jvara' },
          type: { 
            type: 'string', 
            enum: ['Diagnosis', 'Procedure', 'Symptom', 'Lab', 'Observation'],
            example: 'Diagnosis'
          },
          system: { type: 'string', example: 'Ayurveda' },
          localCode: { type: 'string', example: 'NAMASTE_N0001' },
          international: {
            type: 'object',
            properties: {
              icd11Biomed: { type: 'string', example: 'AA00.1' },
              icd11TM2: { type: 'string', example: 'SD11' },
              snomed: { type: 'string', example: '386661006' },
              loinc: { type: 'string', example: '2339-0' }
            }
          },
          synonyms: {
            type: 'array',
            items: { type: 'string' },
            example: ['Fever', 'Jwara', 'Pyrexia']
          }
        }
      },
      FHIRCodeableConcept: {
        type: 'object',
        properties: {
          coding: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                system: { type: 'string' },
                code: { type: 'string' },
                display: { type: 'string' }
              }
            }
          },
          text: { type: 'string' }
        }
      }
    }
  },
  paths: {
    '/autocomplete': {
      get: {
        summary: 'Get autocomplete suggestions',
        parameters: [
          {
            name: 'term',
            in: 'query',
            required: true,
            schema: { type: 'string' },
            description: 'Search term for autocomplete'
          },
          {
            name: 'type',
            in: 'query',
            schema: { 
              type: 'string',
              enum: ['Diagnosis', 'Procedure', 'Symptom', 'Lab', 'Observation']
            },
            description: 'Filter by term type'
          },
          {
            name: 'limit',
            in: 'query',
            schema: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
            description: 'Maximum number of results'
          }
        ],
        responses: {
          200: {
            description: 'Successful response',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    results: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/Term' }
                    },
                    total: { type: 'integer' },
                    hasMore: { type: 'boolean' }
                  }
                }
              }
            }
          }
        }
      }
    },
    '/map': {
      post: {
        summary: 'Map terms to dual codes',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  terms: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        text: { type: 'string' },
                        type: { 
                          type: 'string',
                          enum: ['Diagnosis', 'Procedure', 'Symptom', 'Lab', 'Observation']
                        }
                      },
                      required: ['text', 'type']
                    }
                  }
                },
                required: ['terms']
              }
            }
          }
        },
        responses: {
          200: {
            description: 'Successful mapping',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    mappings: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          inputTerm: { type: 'string' },
                          matchedTerm: { type: 'string' },
                          localCode: { type: 'string' },
                          international: { type: 'object' },
                          confidence: { type: 'number' },
                          fhirCodeableConcept: { $ref: '#/components/schemas/FHIRCodeableConcept' }
                        }
                      }
                    },
                    processedCount: { type: 'integer' },
                    successfulMappings: { type: 'integer' }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
};

const generateDocs = async () => {
  try {
    const docsPath = path.join(__dirname, '..', 'docs', 'openapi.json');
    await fs.mkdir(path.dirname(docsPath), { recursive: true });
    await fs.writeFile(docsPath, JSON.stringify(openApiSpec, null, 2));
    console.log('✅ OpenAPI documentation generated at docs/openapi.json');
  } catch (error) {
    console.error('Error generating docs:', error);
  }
};

if (require.main === module) {
  generateDocs();
}

module.exports = openApiSpec;
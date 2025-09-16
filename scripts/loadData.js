// ===== scripts/loadData.js =====
// Script to load complete dataset into MongoDB

const mongoose = require('mongoose');
const fs = require('fs').promises;
const path = require('path');
require('dotenv').config();

// Use the same schema as in server.js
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

termSchema.index({ 
  inputTerm: 'text', 
  synonyms: 'text', 
  definition: 'text',
  localCode: 'text'
});

const Term = mongoose.model('Term', termSchema);

const loadDataset = async () => {
  try {
    // Connect to MongoDB
    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/ayush_terminology');
    console.log('Connected to MongoDB');

    // Check if data already exists
    const existingCount = await Term.countDocuments();
    if (existingCount > 0) {
      console.log(`Database already contains ${existingCount} terms. Use --force to overwrite.`);
      if (!process.argv.includes('--force')) {
        process.exit(0);
      }
      
      // Clear existing data
      await Term.deleteMany({});
      console.log('Cleared existing data');
    }

    // Load dataset from JSON file
    const datasetPath = '/Users/naveengunasekaran/Downloads/ayush-dual-coding/complete-dataset.json';

    
    try {
      const jsonData = await fs.readFile(datasetPath, 'utf8');
      const dataset = JSON.parse(jsonData);
      
      // Insert terms in batches
      const batchSize = 1000;
      const terms = dataset.terms || dataset; // Handle both formats
      
      console.log(`Loading ${terms.length} terms in batches of ${batchSize}...`);
      
      for (let i = 0; i < terms.length; i += batchSize) {
        const batch = terms.slice(i, i + batchSize);
        await Term.insertMany(batch, { ordered: false });
        console.log(`Loaded batch ${Math.ceil((i + 1) / batchSize)} (${Math.min(i + batchSize, terms.length)}/${terms.length})`);
      }

      console.log(`✅ Successfully loaded ${terms.length} terms`);

      // Create additional indexes for performance
      await Term.createIndexes();
      console.log('✅ Created database indexes');

      // Display statistics
      const stats = await Term.aggregate([
        {
          $group: {
            _id: '$type',
            count: { $sum: 1 },
            systems: { $addToSet: '$system' }
          }
        },
        { $sort: { count: -1 } }
      ]);

      console.log('\n📊 Dataset Statistics:');
      stats.forEach(stat => {
        console.log(`  ${stat._id}: ${stat.count} terms (${stat.systems.join(', ')})`);
      });

    } catch (fileError) {
      if (fileError.code === 'ENOENT') {
        console.log('Dataset file not found. Creating sample data...');
        await loadSampleData();
      } else {
        throw fileError;
      }
    }

  } catch (error) {
    console.error('Error loading dataset:', error);
    process.exit(1);
  } finally {
    await mongoose.connection.close();
    console.log('Database connection closed');
  }
};

const loadSampleData = async () => {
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
      definition: "Elevated body temperature due to imbalanced agni (digestive fire)"
    },
    {
      id: "AYU_002",
      inputTerm: "Prameha",
      type: "Diagnosis",
      system: "Ayurveda",
      localCode: "NAMASTE_N0023",
      localSystem: "http://namaste.ayush.gov.in/codes",
      international: {
        icd11Biomed: "5A11",
        icd11TM2: "PR23"
      },
      synonyms: ["Diabetes mellitus", "Madhumeha"],
      definition: "Metabolic disorder characterized by persistent hyperglycemia"
    },
    {
      id: "PROC_001",
      inputTerm: "Panchakarma - Vamana",
      type: "Procedure",
      system: "Ayurveda",
      localCode: "PMJAY_AYU_PKG_001",
      localSystem: "http://pmjay.gov.in/ayush/procedures",
      international: {
        icd11TM2Procedure: "QH40.0"
      },
      synonyms: ["Therapeutic vomiting", "Emesis therapy"],
      definition: "Medically induced vomiting to eliminate kapha dosha",
      packageRate: 3000,
      duration: "3-5 days",
      preAuth: "Required"
    },
    {
      id: "SYM_001",
      inputTerm: "High body temperature",
      type: "Symptom",
      system: "Universal",
      localCode: null,
      international: {
        snomed: "386661006"
      },
      synonyms: ["Fever", "Pyrexia", "Hyperthermia"],
      definition: "Body temperature above normal range"
    },
    {
      id: "LAB_001",
      inputTerm: "Blood sugar test",
      type: "Lab",
      system: "Universal",
      localCode: null,
      international: {
        loinc: "2339-0"
      },
      synonyms: ["Glucose test", "Blood glucose"],
      definition: "Measurement of glucose concentration in blood",
      unit: "mg/dL"
    }
  ];

  await Term.insertMany(sampleData);
  console.log(`✅ Loaded ${sampleData.length} sample terms`);
};

// Run if called directly
if (require.main === module) {
  loadDataset();
}

module.exports = { loadDataset, Term };
 
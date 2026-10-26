const path = require('node:path');
const fs = require('node:fs');
const file = path.join(__dirname, '../.env.demo');
if (!fs.existsSync(file)) throw new Error('Run npm run demo:setup first.');
require('dotenv').config({ path: file, override: true, quiet: true });
require('../services/demoConfig').assertDemoEnvironment();
require('../index');

const MockKycAdapter = require("./MockKycAdapter");
const DigiLockerSetuAdapter = require("./DigiLockerSetuAdapter");
const { configuration } = require("./kycPolicy");

class KycProviderFactory {
  static getProvider(overrideProvider) {
    const config = configuration();
    const requested = String(overrideProvider || config.provider).toUpperCase();
    if (!config.available || requested !== config.provider) {
      throw new Error("Identity verification is not configured for this environment.");
    }
    return requested === "MOCK" ? new MockKycAdapter() : new DigiLockerSetuAdapter();
  }
}

module.exports = KycProviderFactory;

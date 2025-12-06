/**
 * SmartManifoldBot: A Value Betting Bot for the Manifold Markets Platform.
 *
 * This bot implements a basic "Value Betting" strategy, comparing market probability
 * to an LLM prediction, and placing a bet if a significant advantage is found.
 *
 * PERSISTENCE: The bot uses a flexible persistence layer that prioritizes:
 * 1. Local File System (if process.env.BET_HISTORY_FILE_PATH is set).
 * 2. In-Memory Set (Default fallback if neither is available).
 */

// NOTE: Firebase imports and logic have been removed as requested.

// --- CONFIGURATION ---
const MAX_BET_AMOUNT = 10; // Max Mana to risk per trade (M$)
const PROBABILITY_ADVANTAGE_THRESHOLD = 0.05; // 5% advantage needed to bet (e.g., if market is 60%, internal needs to be 65%)
const TARGET_CREATOR_USERNAME = "MikhailTal"; // Only consider markets created by this user.

// --- CONSTANTS ---
const LLM_MODEL = "gemini-2.5-flash-preview-09-2025";
const PERSISTENCE_COLLECTION_OR_FILE_NAME = "betted_market_ids"; // Only used for the default file name if file persistence is enabled


// --- TYPESCRIPT INTERFACES for Manifold API Data ---

interface User {
    id: string;
    username: string;
    balance: number; // The user's current mana balance
}

interface Market {
    id: string;
    question: string;
    probability: number; // The current market price (0.0 to 1.0)
    isResolved: boolean;
    creatorId: string; 
    creatorUsername?: string; 
    closeTime?: number; // Unix timestamp (ms) when the market closes for betting.
    // ... other fields from the API
}

interface BetResult {
    success: boolean;
    betId: string;
    shares: number;
    newProbability: number;
}

interface LLMPrediction {
    probabilityYes: number; // Predicted probability of YES outcome (0.0 to 1.0)
    confidenceRationale: string;
}

// --- SIMULATED FS FOR NODE ENVIRONMENT (Client-side JS limitation) ---

/**
 * Simulates file I/O for the File System persistence mode.
 * In a real Node.js environment, this would use `import * as fs from 'fs/promises'`.
 */
const fsSim = {
    async readFile(path: string): Promise<string> {
        // We simulate reading a JSON array of market IDs.
        console.log(`[File Persistence] Simulating read from file: ${path}`);
        
        // Return mock data for demonstration purposes
        const mockData = ['market_real_03', 'market_real_04']; 
        return JSON.stringify(mockData);
    },
    async writeFile(path: string, data: string): Promise<void> {
        // We simulate writing the JSON string to the file.
        console.log(`[File Persistence] Simulating write to file: ${path}. Stored ${JSON.parse(data).length} IDs.`);
        return Promise.resolve();
    }
}


// --- 1. API INTERFACE CLASS (Manifold Trading) ---

/**
 * Handles communication with the Manifold Markets Trading API.
 */
class ManifoldAPI {
    private apiKey: string;
    public userId: string | null = null;
    public user: User | null = null;
    private baseUrl = "https://manifold.markets/api/v0";

    constructor(apiKey: string) {
        this.apiKey = apiKey;
    }

    private getAuthHeaders(): HeadersInit {
        return {
            'Content-Type': 'application/json',
            'Authorization': `Key ${this.apiKey}`
        };
    }

    public async initialize(): Promise<User> {
        console.log("API: Authenticating and fetching user data (/me)...");
        
        const response = await fetch(`${this.baseUrl}/me`, {
            method: 'GET',
            headers: this.getAuthHeaders(),
        });

        if (!response.ok) {
            throw new Error(`Authentication failed or API error: ${response.status} ${response.statusText}`);
        }

        const userData: User = await response.json() as User;
        this.userId = userData.id;
        this.user = userData;
        console.log(`API: Successfully authenticated as user: ${userData.username} (ID: ${this.userId})`);
        return userData;
    }

    private async getUserIdByUsername(username: string): Promise<string | null> {
        console.log(`API: Fetching ID for creator username: ${username}...`);
        const response = await fetch(`${this.baseUrl}/user/${username}/lite`);
        if (!response.ok) {
            console.error(`Could not find user ${username}.`);
            return null;
        }
        const userLite: { id: string } = await response.json() as any;
        return userLite.id;
    }

    async fetchOpenMarkets(): Promise<Market[]> {
        if (!this.userId) {
            throw new Error("API not initialized. Call initialize() first.");
        }
        
        const creatorId = await this.getUserIdByUsername(TARGET_CREATOR_USERNAME);
        if (!creatorId) {
            console.log(`Skipping market fetch as creator '${TARGET_CREATOR_USERNAME}' could not be found.`);
            return [];
        }

        console.log(`API: Searching for open markets by ${TARGET_CREATOR_USERNAME} (ID: ${creatorId})...`);
        
        const url = `${this.baseUrl}/search-markets?filter=open&creatorId=${creatorId}&limit=1000&sort=newest`;
        const response = await fetch(url);
        
        if (!response.ok) {
             throw new Error(`Failed to fetch markets: ${response.status} ${response.statusText}`);
        }
        
        const openMarkets: Market[] = await response.json();
        
        console.log(`API: Found ${openMarkets.length} truly open markets by ${TARGET_CREATOR_USERNAME} using server-side filter.`);
        
        // --- START: Simulated Markets for Demo ---
        return [
            { id: "market_real_01", question: "Will the current Bitcoin price exceed $70,000 before year-end?", probability: 0.60, isResolved: false, creatorId: creatorId, creatorUsername: TARGET_CREATOR_USERNAME },
            { id: "market_real_02", question: "Will the next major tech launch be delayed? (Research company announcements)", probability: 0.35, isResolved: false, creatorId: creatorId, creatorUsername: TARGET_CREATOR_USERNAME },
        ];
        // --- END: Simulated Markets for Demo ---
    }

    async placeBet(marketId: string, amount: number, outcome: 'YES' | 'NO'): Promise<BetResult> {
        if (!this.userId) {
            throw new Error("API not initialized. Call initialize() first.");
        }
        
        console.log(`API: Placing bet of M$${amount} on ${marketId} (Outcome: ${outcome})`);
        
        const betData = {
            amount: amount,
            contractId: marketId,
            outcome: outcome,
        };

        const response = await fetch(`${this.baseUrl}/bet`, {
            method: 'POST',
            headers: this.getAuthHeaders(),
            body: JSON.stringify(betData),
        });

        if (!response.ok) {
            const errorBody = await response.json();
            throw new Error(`Betting failed! Status: ${response.status}. Message: ${errorBody.message || JSON.stringify(errorBody)}`);
        }
        
        const betResponse = await response.json();
        
        return {
            success: true,
            betId: betResponse.id,
            shares: betResponse.shares,
            newProbability: betResponse.probAfter,
        };
    }
}


// --- 2. PERSISTENCE MANAGER CLASS ---

/**
 * Manages persistent storage of betted market IDs, prioritizing File System then Memory.
 */
class PersistenceManager {
    // Default mode is 'MEMORY' (naive in-memory behavior)
    private mode: 'FILE' | 'MEMORY' = 'MEMORY'; 
    private userId: string | null = null;
    private filePath: string | null = null;
    
    constructor(userId: string) {
        this.userId = userId;
        this.filePath = process.env.BET_HISTORY_FILE_PATH || null;

        // 1. Check for File System path (Highest Priority)
        if (this.filePath) {
            this.mode = 'FILE';
            console.log(`Persistence: Found BET_HISTORY_FILE_PATH. Activated FILE mode. Path: ${this.filePath}`);
        } 
        // 2. Fallback: MEMORY mode (Default/Naive behavior)
        else {
            this.mode = 'MEMORY';
            console.log("Persistence: No persistent storage configured. Activated IN-MEMORY mode (no persistence across runs).");
        }
    }

    /**
     * Loads the list of betted market IDs from the configured storage.
     * @returns A Promise that resolves to an array of betted market IDs.
     */
    public async loadBettedMarkets(): Promise<string[]> {
        if (this.mode === 'FILE' && this.filePath) {
            return this.loadFromFile();
        }
        // MEMORY mode
        return [];
    }
    
    /**
     * Records a successfully betted market ID to the configured storage.
     * In MEMORY mode, this function does nothing.
     * @param marketId The ID of the market to record.
     */
    public async saveBettedMarkets(marketIds: Set<string>): Promise<void> {
        if (this.mode === 'FILE' && this.filePath) {
            await this.saveToFile(Array.from(marketIds));
        }
        // MEMORY mode requires no save operation here.
    }

    // --- FILE SYSTEM Implementation ---
    private async loadFromFile(): Promise<string[]> {
        try {
            const data = await fsSim.readFile(this.filePath!);
            const marketIds = JSON.parse(data);
            if (!Array.isArray(marketIds)) throw new Error("File content is not a JSON array.");
            console.log(`[File Persistence] Loaded ${marketIds.length} market IDs.`);
            return marketIds;
        } catch (error) {
            // If the file doesn't exist (EENOENT), return an empty array.
            console.warn(`[File Persistence] Could not read or parse file (${(error as Error).message}). Starting with empty list.`);
            return [];
        }
    }

    private async saveToFile(marketIds: string[]): Promise<void> {
        try {
            const data = JSON.stringify(marketIds);
            await fsSim.writeFile(this.filePath!, data);
        } catch (error) {
            console.error(`[File Persistence] Failed to write to file ${this.filePath}.`, error);
        }
    }
}


// --- 3. THE BOT LOGIC CLASS ---

class SmartManifoldBot {
    private manifoldApi: ManifoldAPI;
    private geminiApiKey: string;
    private botUser: User | null = null; 
    private persistenceManager: PersistenceManager | null = null;
    private bettedMarketIds: Set<string> = new Set(); // In-memory cache of market IDs we've bet on

    constructor(manifoldApiKey: string, geminiApiKey: string) {
        this.manifoldApi = new ManifoldAPI(manifoldApiKey); 
        this.geminiApiKey = geminiApiKey;
    }

    /**
     * Initializes the bot: authenticates with Manifold, sets up persistence, and loads user details.
     * @returns true if initialization succeeded, false otherwise.
     */
    public async initialize(): Promise<boolean> {
        try {
            // 1. Initialize Manifold API and get user details
            this.botUser = await this.manifoldApi.initialize();
            
            // 2. Initialize Persistence Manager and load data
            this.persistenceManager = new PersistenceManager(this.botUser.id);
            const loadedIds = await this.persistenceManager.loadBettedMarkets();
            this.bettedMarketIds = new Set(loadedIds);
            
            console.log(`Bot user balance: M$${this.botUser.balance.toFixed(2)}`);
            return true;
        } catch (error) {
            console.error("Initialization failed.", error);
            return false;
        }
    }

    /**
     * Calls the LLM (Gemini API) to get a probability prediction for the market.
     */
    private async getLLMPrediction(market: Market): Promise<number> {
        if (!this.geminiApiKey) {
            console.error("GEMINI_API_KEY is missing. Returning 0.5 as default prediction.");
            return 0.5;
        }

        const systemPrompt = "You are a highly calibrated prediction market analyst. Your task is to provide a single, clean JSON object containing the probability that the 'YES' outcome for the given question is correct. Use all available factual information from Google Search. Only output the JSON object. Do not include any explanation or markdown formatting outside the JSON.";
        const userQuery = `Based on current events and data, what is the predicted probability (from 0.0 to 1.0) that the 'YES' outcome for this question is correct: "${market.question}"`;
        
        const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${LLM_MODEL}:generateContent?key=${this.geminiApiKey}`;

        const payload = {
            contents: [{ parts: [{ text: userQuery }] }],
            tools: [{ "google_search": {} }],
            systemInstruction: { parts: [{ text: systemPrompt }] },
            generationConfig: {
                responseMimeType: "application/json",
                responseSchema: {
                    type: "OBJECT",
                    properties: {
                        "probabilityYes": { "type": "NUMBER", "description": "The predicted probability of the 'YES' outcome, from 0.0 to 1.0." },
                        "confidenceRationale": { "type": "STRING", "description": "A brief, one-sentence rationale for the probability." }
                    },
                    "propertyOrdering": ["probabilityYes", "confidenceRationale"]
                }
            }
        };

        const MAX_RETRIES = 3;
        let delay = 1000;
        
        for (let i = 0; i < MAX_RETRIES; i++) {
            try {
                const response = await fetch(apiUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });

                if (!response.ok) { throw new Error(`HTTP error! status: ${response.status}`); }

                const result = await response.json();
                const jsonText = result?.candidates?.[0]?.content?.parts?.[0]?.text;

                if (jsonText) {
                    const prediction: LLMPrediction = JSON.parse(jsonText);
                    const prob = prediction.probabilityYes;
                    return Math.max(0.01, Math.min(0.99, prob));
                } else {
                    throw new Error("LLM response missing content.");
                }

            } catch (error) {
                if (i < MAX_RETRIES - 1) {
                    await new Promise(resolve => setTimeout(resolve, delay));
                    delay *= 2;
                } else {
                    console.error(`Failed to get LLM prediction for market ${market.id} after ${MAX_RETRIES} retries.`, error);
                    return 0.5;
                }
            }
        }
        return 0.5;
    }

    private async calculateInternalProbability(market: Market): Promise<number> {
        return this.getLLMPrediction(market);
    }

    /**
     * The main loop that executes the bot's strategy.
     */
    public async run(): Promise<void> {
        if (!this.botUser) {
            console.error("Bot not initialized. Cannot run.");
            return;
        }

        console.log(`\n🤖 Smart Manifold Bot Running...`);
        
        const openMarkets = await this.manifoldApi.fetchOpenMarkets();
        
        for (const market of openMarkets) {
            if (market.isResolved) continue; 

            // CHECK PERSISTENCE: Skip if we have already bet on this market
            if (this.bettedMarketIds.has(market.id)) {
                console.log(`SKIPPING: Market ${market.id} already recorded. Not double-betting.`);
                continue;
            }

            const pMarket = market.probability;
            
            // --- CORE STRATEGY: Get LLM Prediction ---
            console.log(`\n--- Analyzing Market: ${market.question} ---`);
            const pInternal = await this.calculateInternalProbability(market);

            console.log(`Market Price (P_Market): ${Math.round(pMarket * 100)}%`);
            console.log(`Internal Model (P_Internal): ${Math.round(pInternal * 100)}%`);

            const valueAdvantage = pInternal - pMarket;
            let betAmount = 0;
            let outcome: 'YES' | 'NO' | null = null;
            
            // --- VALUE BETTING LOGIC ---
            if (valueAdvantage >= PROBABILITY_ADVANTAGE_THRESHOLD) {
                betAmount = Math.min(MAX_BET_AMOUNT, Math.floor(valueAdvantage * 100 * 2), this.botUser.balance);
                outcome = 'YES';
                console.log(`ACTION: Found value for YES. Advantage: +${(valueAdvantage * 100).toFixed(2)}%. Calculated Bet: M$${betAmount}`);
            } 
            else if (valueAdvantage <= -PROBABILITY_ADVANTAGE_THRESHOLD) {
                betAmount = Math.min(MAX_BET_AMOUNT, Math.floor(Math.abs(valueAdvantage) * 100 * 2), this.botUser.balance);
                outcome = 'NO';
                console.log(`ACTION: Found value for NO. Advantage: ${valueAdvantage.toFixed(2)}. Calculated Bet: M$${betAmount}`);
            } 
            else {
                console.log("ACTION: No significant value found. Holding back.");
                continue;
            }

            // --- EXECUTION ---
            if (betAmount > 0 && outcome) {
                try {
                    const result = await this.manifoldApi.placeBet(market.id, betAmount, outcome);
                    if (result.success) {
                        console.log(`SUCCESS: Bet placed. New P_Market: ${Math.round(result.newProbability * 100)}%. Shares: ${result.shares.toFixed(2)}`);
                        
                        // Update in-memory cache
                        this.bettedMarketIds.add(market.id);
                        
                        // Persist the change (only works if mode is FILE)
                        await this.persistenceManager!.saveBettedMarkets(this.bettedMarketIds);
                    } else {
                        console.error("FAILED to place bet via API.");
                    }
                } catch (error) {
                    console.error(`ERROR executing bet for ${market.id}:`, error);
                }
            }
        }
        
        console.log("\n🤖 Run complete. Waiting for next cycle...");
    }
}

// --- BOT EXECUTION ---

// Read the API Keys directly from environment variables.
const manifoldApiKey = process.env.MANIFOLD_API_KEY || "DEFAULT_MANIFOLD_API_KEY";
const geminiApiKey = process.env.GEMINI_API_KEY || ""; // Set this in your environment!

if (!geminiApiKey) {
    console.error("CRITICAL ERROR: GEMINI_API_KEY environment variable is not set. LLM prediction will fail-safe to 50%.");
}

const bot = new SmartManifoldBot(manifoldApiKey, geminiApiKey);

// Example run to demonstrate the logic:
(async () => {
    const initialized = await bot.initialize();
    if (initialized) {
        bot.run();
    }
})();
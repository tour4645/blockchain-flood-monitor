import { createPublicClient, http, formatUnits, parseAbi } from 'https://esm.sh/viem';

// --- CONFIGURATION ---
const JIBCHAIN = {
    id: 8899,
    name: 'JIBCHAIN L1',
    network: 'jibchain',
    nativeCurrency: { name: 'JIB', symbol: 'JIB', decimals: 18 },
    rpcUrls: {
        default: { http: ['https://rpc-l1.jibchain.net'] },
        public: { http: ['https://rpc-l1.jibchain.net'] }
    },
    blockExplorers: {
        default: { name: 'JIBScan', url: 'https://exp.jibchain.net' }
    }
};

const FACTORY_ADDRESS = '0x63bB41b79b5aAc6e98C7b35Dcb0fE941b85Ba5Bb';
const STORE_ADDRESS = '0x0994Bc66b2863f8D58C8185b1ed6147895632812'; // FloodBoy016
const UNIVERSAL_SIGNER = '0xcB0e58b011924e049ce4b4D62298Edf43dFF0BDd';

const FACTORY_ABI = parseAbi([
    'function getStoreInfo(address store) view returns (string nickname, address owner, uint256 authorizedSensorCount, uint128 deployedBlock, string description)'
]);

const STORE_ABI = parseAbi([
    'function getAllFields() view returns ((string name, string unit, string dtype)[])',
    'function getLatestRecord(address sensor) view returns (uint256 timestamp, int256[] values)',
    'event RecordStored(address indexed sensor, uint256 timestamp, int256[] values)'
]);

// --- APP STATE ---
class FloodBoyApp {
    constructor() {
        this.client = createPublicClient({
            chain: JIBCHAIN,
            transport: http()
        });
        
        this.activeChartType = 'waterDepth'; // 'waterDepth' or 'batteryVoltage'
        this.chart = null;
        this.historicalData = [];
        this.fields = [];
        
        this.init();
    }

    async init() {
        try {
            await this.fetchMetadata();
            await this.fetchLatestData();
            await this.fetchHistoricalData();
            this.updateLoop();
        } catch (error) {
            console.error('Initialization error:', error);
            document.getElementById('store-nickname').innerText = 'Connection Error';
        }
    }

    async fetchMetadata() {
        const [nickname, owner, sensorCount, deployedBlock, description] = await this.client.readContract({
            address: FACTORY_ADDRESS,
            abi: FACTORY_ABI,
            functionName: 'getStoreInfo',
            args: [STORE_ADDRESS]
        });

        // Update UI
        document.getElementById('store-nickname').innerText = nickname;
        document.getElementById('store-description').innerText = description;
        document.getElementById('deployed-block').innerText = `#${deployedBlock}`;
        document.getElementById('sensor-count').innerText = sensorCount.toString();
        
        const storeLink = document.getElementById('store-address-link');
        storeLink.innerText = `${STORE_ADDRESS.slice(0,6)}...${STORE_ADDRESS.slice(-4)}`;
        storeLink.href = `${JIBCHAIN.blockExplorers.default.url}/address/${STORE_ADDRESS}`;

        const ownerLink = document.getElementById('owner-link');
        ownerLink.innerText = `${owner.slice(0,6)}...${owner.slice(-4)}`;
        ownerLink.href = `${JIBCHAIN.blockExplorers.default.url}/address/${owner}`;
    }

    async fetchLatestData() {
        const blockNumber = await this.client.getBlockNumber();
        document.getElementById('current-block').innerText = blockNumber.toString();

        this.fields = await this.client.readContract({
            address: STORE_ADDRESS,
            abi: STORE_ABI,
            functionName: 'getAllFields'
        });

        const [timestamp, values] = await this.client.readContract({
            address: STORE_ADDRESS,
            abi: STORE_ABI,
            functionName: 'getLatestRecord',
            args: [UNIVERSAL_SIGNER]
        });

        const date = new Date(Number(timestamp) * 1000);
        document.getElementById('last-updated').innerText = date.toLocaleTimeString();

        this.renderTable(values);
    }

    renderTable(values) {
        const tbody = document.getElementById('data-body');
        tbody.innerHTML = '';

        this.fields.forEach((field, index) => {
            // Only show main metrics (avoiding raw min/max fields if they exist separately)
            if (field.name.includes('_min') || field.name.includes('_max') || field.name.includes('_count')) return;

            const row = document.createElement('tr');
            
            // Format Metric Name (Title Case)
            let displayName = field.name.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
            
            // Find associated min/max/count if they exist
            const minVal = this.findFieldValue(field.name + '_min', values);
            const maxVal = this.findFieldValue(field.name + '_max', values);
            const countVal = this.findFieldValue(field.name + '_count', values);

            if (countVal !== null) {
                displayName += ` <span class="count-badge">${countVal} samples</span>`;
            }

            row.innerHTML = `
                <td class="metric-name">${displayName}</td>
                <td>${this.formatValue(values[index], field.unit)}</td>
                <td>${minVal !== null ? this.formatValue(minVal, field.unit) : '-'}</td>
                <td>${maxVal !== null ? this.formatValue(maxVal, field.unit) : '-'}</td>
            `;
            tbody.appendChild(row);
        });
    }

    findFieldValue(name, values) {
        const idx = this.fields.findIndex(f => f.name === name);
        return idx !== -1 ? values[idx] : null;
    }

    formatValue(val, unit) {
        const num = Number(val);
        const baseUnit = unit.replace(/ x\d+/, '');
        
        if (unit.includes('x10000')) {
            return (num / 10000).toFixed(4) + ' ' + baseUnit;
        } else if (unit.includes('x1000')) {
            return (num / 1000).toFixed(3) + ' ' + baseUnit;
        } else if (unit.includes('x100')) {
            return (num / 100).toFixed(3) + ' ' + baseUnit;
        }
        return num + ' ' + unit;
    }

    async fetchHistoricalData() {
        const currentBlock = await this.client.getBlockNumber();
        const fromBlock = currentBlock - 10000n; // ~8 hours of history

        const logs = await this.client.getContractEvents({
            address: STORE_ADDRESS,
            abi: STORE_ABI,
            eventName: 'RecordStored',
            args: { sensor: UNIVERSAL_SIGNER },
            fromBlock: fromBlock
        });

        const waterIdx = this.fields.findIndex(f => f.name === 'water_depth');
        const battIdx = this.fields.findIndex(f => f.name === 'battery_voltage');

        this.historicalData = logs.map(log => ({
            t: new Date(Number(log.args.timestamp) * 1000),
            water: Number(log.args.values[waterIdx]) / 10000,
            batt: Number(log.args.values[battIdx]) / 100
        })).sort((a, b) => a.t - b.t);

        document.getElementById('chart-loading').style.display = 'none';
        this.renderChart();
    }

    renderChart() {
        const ctx = document.getElementById('sensorChart').getContext('2d');
        const isWater = this.activeChartType === 'waterDepth';
        
        const label = isWater ? 'Water Depth (m)' : 'Battery Voltage (V)';
        const color = isWater ? '#3B82F6' : '#10B981';
        const data = this.historicalData.map(d => ({
            x: d.t,
            y: isWater ? d.water : d.batt
        }));

        if (this.chart) {
            this.chart.destroy();
        }

        this.chart = new Chart(ctx, {
            type: 'line',
            data: {
                datasets: [{
                    label: label,
                    data: data,
                    borderColor: color,
                    backgroundColor: color + '20',
                    borderWidth: 2,
                    fill: true,
                    tension: 0.4,
                    pointRadius: 0
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                    x: {
                        type: 'time',
                        time: { unit: 'hour' },
                        grid: { color: 'rgba(255,255,255,0.05)' },
                        ticks: { color: '#9ba0aa' }
                    },
                    y: {
                        grid: { color: 'rgba(255,255,255,0.05)' },
                        ticks: { color: '#9ba0aa' }
                    }
                },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        mode: 'index',
                        intersect: false,
                        backgroundColor: '#141418',
                        titleColor: '#f3f3f3',
                        bodyColor: '#f3f3f3',
                        borderColor: 'rgba(255,255,255,0.1)',
                        borderWidth: 1
                    }
                }
            }
        });
    }

    setActiveChart(type) {
        this.activeChartType = type;
        
        // Update UI
        document.getElementById('chart-title').innerText = (type === 'waterDepth' ? 'Water Depth' : 'Battery Voltage') + ' Over Time';
        document.getElementById('toggle-water').classList.toggle('active', type === 'waterDepth');
        document.getElementById('toggle-battery').classList.toggle('active', type === 'batteryVoltage');
        
        this.renderChart();
    }

    updateLoop() {
        setInterval(async () => {
            await this.fetchLatestData();
        }, 15000); // Update every 15s
    }
}

// Global instance for onclick handlers
window.app = new FloodBoyApp();

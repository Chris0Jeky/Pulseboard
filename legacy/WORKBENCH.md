# Pulseboard

> **Frozen legacy runtime.** Since 2026-09-26 this workbench lives under `legacy/`: run every
> command below from the `legacy/` directory (for example `cd legacy && ./scripts/dev_start.sh`).
> See [README.md](README.md) in this directory for its status.

Real-time, pluggable data dashboard for developers and tinkerers.

Pulseboard is a web-first, real-time dashboard platform that lets users monitor arbitrary data feeds (system metrics, repo stats, financial prices, IoT sensors, etc.) via a modern browser UI. It is designed to run both locally (offline-first, via `localhost`) and as a deployed web application.

## Features

- **Real-time streaming** via WebSockets with auto-reconnection
- **Pluggable feed system** - easily add new data sources
- **Multiple panel types** - time-series charts, stat tiles, bar charts
- **Interactive dashboard** - drag and drop panels, resize with grid snapping
- **Feed testing UI** - validate feeds before deploying
- **PWA support** - install as desktop/mobile app, offline-capable
- **Modern tech stack** - FastAPI, Vue 3, TypeScript, ECharts, TailwindCSS
- **Comprehensive testing** - Backend 85% coverage, Frontend 56 tests
- **Three built-in feeds**:
  - System Metrics (CPU, RAM, disk usage via psutil)
  - HTTP JSON (poll a JSON API on this computer, or on hosts you allow)
  - Crypto Prices (real-time cryptocurrency prices via CoinGecko)

## Missing feed data

Stat and time-series panels clear their displayed reading/trend or plotted buffer when the latest
feed payload explicitly reports `status: "missing"`. They show its error text, or `No data` when
no usable text is supplied, and resume on a valid numeric sample. Stored feed history is retained.
Remounting a time-series panel or refreshing its feed IDs restores only samples after the last
stored missing marker, so hydration does not undo the displayed buffer reset.
This does not infer outages from silence or resolve cached-message delivery ordering.

## Tech Stack

### Backend
- Python 3.11+
- FastAPI (REST API + WebSockets)
- SQLModel (ORM with Pydantic)
- SQLite (database)
- psutil (system metrics)
- httpx (HTTP client)

### Frontend
- Vue 3 + Vite
- TypeScript
- Pinia (state management)
- TailwindCSS (styling)
- Apache ECharts (charts)

## Quick Start

### Prerequisites

- Python 3.11 or higher
- Node.js 18+ (for frontend, coming soon)

### Backend Setup

1. **Clone the repository**

```bash
git clone <repository-url>
cd Pulseboard
```

2. **Use the development startup script**

```bash
./scripts/dev_start.sh
```

This script will:
- Create a virtual environment
- Install all dependencies
- Start the backend server on `http://localhost:8000`

3. **Seed demo data** (optional, in a new terminal)

```bash
# Activate virtual environment
source venv/bin/activate

# Run seed script
python scripts/seed_demo_data.py
```

This creates:
- A demo dashboard with system metrics and crypto prices
- System metrics feed (CPU, RAM, disk)
- Bitcoin and Ethereum price feeds
- 6 panels showing live data

4. **Access the API**

- API docs: `http://localhost:8000/docs`
- Health check: `http://localhost:8000/health`
- Interactive API documentation: `http://localhost:8000/redoc`

### Manual Backend Setup

If you prefer manual setup:

```bash
# Create virtual environment
python3 -m venv venv
source venv/bin/activate  # On Windows: venv\Scripts\activate

# Install dependencies
pip install -r backend/requirements.txt

# Run the server
cd backend
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

### Frontend Setup

1. **Use the development startup script**

```bash
./scripts/dev_start_frontend.sh
```

This script will:
- Install dependencies if needed
- Start the frontend development server on `http://localhost:5173`

2. **Access the application**

Open your browser and navigate to `http://localhost:5173`

The frontend will automatically proxy API requests to the backend.

### Manual Frontend Setup

If you prefer manual setup:

```bash
# Navigate to frontend directory
cd frontend/pulseboard-web

# Install dependencies
npm install

# Run development server
npm run dev

# Build for production
npm run build
```

## Docker Deployment (Production)

The easiest way to deploy Pulseboard is using Docker. All necessary configuration files are included.

### Prerequisites

- Docker 20.10 or later
- Docker Compose 2.0 or later

### Quick Start with Docker

1. **Clone the repository**

```bash
git clone <repository-url>
cd Pulseboard
```

2. **Configure environment** (optional)

```bash
cp .env.example .env
# Edit .env if needed
```

3. **Start with one command**

```bash
# Using the helper script
./scripts/start.sh --build --detach

# Or directly with docker-compose
docker-compose up -d
```

4. **Access the application**

- Frontend: http://localhost
- Backend API: http://localhost:8000
- API Docs: http://localhost:8000/docs

### Docker Management

```bash
# View logs
docker-compose logs -f

# Check status
docker-compose ps
./scripts/status.sh

# Stop services
docker-compose stop
./scripts/stop.sh

# Restart services
docker-compose restart

# Backup database
./scripts/backup.sh

# Restore from backup
./scripts/restore.sh ./backups/pulseboard_backup_YYYYMMDD_HHMMSS.db
```

### Development Mode with Docker

For local development with hot-reload:

```bash
# Using the helper script
./scripts/start.sh --dev

# Or directly with docker-compose
docker-compose -f docker-compose.dev.yml up
```

Features:
- Live code reload for backend and frontend
- Source code mounted as volumes
- Debug logging enabled

### Docker Architecture

**Backend Container**
- Multi-stage build (Python 3.11 slim)
- Non-root user for security
- SQLite database persisted in volume
- Health checks enabled
- Port 8000 exposed

**Frontend Container**
- Built with Node 20, served with Nginx
- Optimized static files
- Gzip compression
- SPA routing configured
- Port 80 exposed

**Volumes**
- `pulseboard-backend-data`: Persistent SQLite database
- `pulseboard-backend-logs`: Application logs

For detailed Docker documentation, see [DOCKER.md](DOCKER.md).

## Architecture

### Data Flow

1. **Feed Manager** loads enabled feed definitions from database
2. **Feeds** run as background asyncio tasks, fetching data periodically
3. **DataHub** receives feed events and maintains latest values + history
4. **WebSocket connections** subscribe to dashboards
5. **DataHub** broadcasts feed updates to relevant dashboard connections
6. **Frontend** receives updates via WebSocket and updates charts in real-time

### Key Components

#### Backend

- **`app/core/`** - Configuration and logging
- **`app/db/`** - Database engine and session management
- **`app/models/`** - SQLModel definitions for Dashboard, Feed, Panel
- **`app/feeds/`** - Feed implementations and registry
  - `base.py` - Abstract BaseFeed class
  - `system_metrics.py` - System metrics via psutil
  - `http_json.py` - Generic HTTP JSON polling
  - `crypto_price.py` - Cryptocurrency prices
  - `manager.py` - Feed lifecycle management
- **`app/hub/`** - DataHub for event management and broadcasting
- **`app/api/routes/`** - REST API endpoints
- **`app/ws/`** - WebSocket router and connection manager
- **`app/main.py`** - FastAPI application and lifespan management

#### Frontend

- **`src/types/`** - TypeScript interfaces matching backend models
- **`src/api/`** - API client for backend communication
- **`src/stores/`** - Pinia stores for state management
  - `dashboards.ts` - Dashboard CRUD operations
  - `liveData.ts` - Feed event storage and history
  - `ui.ts` - UI state (WebSocket status, dark mode)
- **`src/composables/`** - Reusable composition functions
  - `useDashboardWebSocket.ts` - WebSocket management with auto-reconnect
- **`src/components/panels/`** - Panel components
  - `PanelStat.vue` - Single value with trend
  - `PanelTimeseries.vue` - Line chart with ECharts
  - `PanelBar.vue` - Bar chart with ECharts
- **`src/views/`** - Page components
  - `DashboardListView.vue` - Dashboard grid and creation
  - `DashboardLiveView.vue` - Live dashboard with panels
- **`src/router/`** - Vue Router configuration

## API Endpoints

### Dashboards

- `GET /api/dashboards` - List all dashboards
- `POST /api/dashboards` - Create dashboard
- `GET /api/dashboards/{id}` - Get dashboard with panels
- `PATCH /api/dashboards/{id}` - Update dashboard
- `DELETE /api/dashboards/{id}` - Delete dashboard
- `GET /api/dashboards/{id}/feed-ids` - Get feed IDs used by dashboard

### Feeds

- `GET /api/feeds` - List all feed definitions
- `GET /api/feeds/types` - List available feed types with metadata
- `POST /api/feeds` - Create feed definition
- `GET /api/feeds/{id}` - Get feed definition
- `PATCH /api/feeds/{id}` - Update feed definition
- `DELETE /api/feeds/{id}` - Delete feed definition
- `POST /api/feeds/{id}/test` - Test feed and return sample data

### Panels

- `POST /api/dashboards/{dashboard_id}/panels` - Create panel
- `PATCH /api/dashboards/{dashboard_id}/panels/{panel_id}` - Update panel
- `DELETE /api/dashboards/{dashboard_id}/panels/{panel_id}` - Delete panel
- `GET /api/panels/{id}` - Get panel by ID

### WebSocket

- `WS /ws/dashboards/{dashboard_id}` - Real-time dashboard updates

## Feed Types

### System Metrics

Monitors system CPU, RAM, and optionally disk/network.

**Config:**
```json
{
  "interval_sec": 5,
  "include_disk": true,
  "include_network": false
}
```

**Output:**
```json
{
  "cpu_percent": 45.2,
  "memory_percent": 68.1,
  "memory_used_gb": 10.9,
  "memory_total_gb": 16.0,
  "disk_percent": 72.3,
  "disk_used_gb": 361.5,
  "disk_total_gb": 500.0
}
```

### HTTP JSON

Polls a JSON endpoint on this computer. To reach anything else, list it in `HTTP_FEED_ALLOWED_HOSTS`
(comma-separated) and restart the backend. Docker Compose reads it from `legacy/.env`; a backend started by
hand reads `.env` in the folder it is started from, `legacy/backend`.


- a host name (`api.github.com`) is allowed only where it resolves to a public address;
- a private address must be listed itself, as an address or a network (`192.168.1.20`, `10.0.0.0/24`).

The feed connects to the exact address it checked, does not follow redirects and ignores proxy settings
from the environment. In Docker, "this computer" is the backend container. The API has no sign-in, so
anyone who can reach it can make these feeds send any method and headers to any port on this computer and
on the listed hosts, and read the answers. Do not expose it to a network you do not trust.

**Config:**
```json
{
  "url": "http://localhost:8000/health",
  "interval_sec": 60,
  "method": "GET",
  "headers": {},
  "path": "status"
}
```

### Crypto Price

Fetches cryptocurrency prices from CoinGecko.

**Config:**
```json
{
  "coin_id": "bitcoin",
  "vs_currency": "usd",
  "interval_sec": 30,
  "include_market_data": true
}
```

**Output:**
```json
{
  "coin_id": "bitcoin",
  "vs_currency": "usd",
  "price": 69420.50,
  "market_cap": 1360000000000,
  "24h_volume": 28500000000,
  "24h_change": 2.45
}
```

## Development

### Running Tests

**Backend Tests:**
```bash
# Activate virtual environment
source venv/bin/activate

# Run all backend tests with coverage
cd backend
pytest

# Run specific test file
pytest tests/unit/test_feeds.py

# Run with verbose output and coverage
pytest -v --cov
```

**Frontend Tests:**
```bash
# Navigate to frontend directory
cd frontend/pulseboard-web

# Run tests once
npm run test:run

# Run tests in watch mode
npm test

# Run tests with UI
npm run test:ui

# Run tests with coverage
npm run test:coverage
```

**Test Coverage:**
- Backend: ~85% (30+ unit & integration tests)
- Frontend: 56 tests covering API client, stores, and utilities

### Code Quality

```bash
# Format code with black
black backend/app backend/tests

# Lint with ruff
ruff check backend/app

# Type checking with mypy
mypy backend/app
```

## Project Structure

```
pulseboard/
├── README.md
├── pyproject.toml
├── .env.example
├── backend/
│   ├── app/
│   │   ├── core/         # Config and logging
│   │   ├── db/           # Database setup
│   │   ├── models/       # SQLModel definitions
│   │   ├── feeds/        # Feed implementations
│   │   ├── hub/          # DataHub and events
│   │   ├── api/          # REST API routes
│   │   ├── ws/           # WebSocket router
│   │   └── main.py       # FastAPI app
│   ├── tests/
│   │   ├── unit/         # Unit tests
│   │   └── integration/  # Integration tests
│   └── requirements.txt
├── frontend/             # Vue 3 app (coming soon)
└── scripts/
    ├── seed_demo_data.py
    └── dev_start.sh
```

## Roadmap

- [x] Backend core (FastAPI, SQLModel, database)
- [x] Feed system (BaseFeed, SystemMetrics, HTTP JSON, Crypto)
- [x] DataHub for event management
- [x] REST API endpoints
- [x] WebSocket streaming with auto-reconnect
- [x] Seed demo data
- [x] Vue 3 frontend with TypeScript
- [x] Dashboard and panel components
- [x] ECharts integration
- [x] Real-time WebSocket updates
- [x] Dark mode UI with modern gradients and animations
- [x] Panel editing and dashboard management UI
- [x] Feed management UI with create/edit/delete
- [x] Feed testing endpoint and UI
- [x] Panel drag and drop repositioning
- [x] Panel resize with grid snapping
- [x] Docker deployment setup
- [x] Comprehensive backend test coverage (85%)
- [x] Frontend testing infrastructure (56 tests)
- [x] PWA support (manifest, service worker, icons)
- [ ] E2E testing with Playwright
- [ ] Additional feed types (Git metrics, Taskdeck)
- [ ] Desktop wrapper (Electron/Tauri)
- [ ] User authentication and multi-tenancy
- [ ] Alerting and notifications

## License

The owner-authored application is licensed under GNU GPL version 3 only
(`GPL-3.0-only`). See `../LICENSE`, `../RELICENSING.md`, and
`../THIRD_PARTY_NOTICES.md` at the repository root. Dependencies, generated Tailwind output, and framework
assets retain their own licences.

## Contributing

Contributions welcome! This is primarily a personal project, but pull requests are encouraged.

For questions or issues, please open a GitHub issue.

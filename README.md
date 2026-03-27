# Практична робота 13.2 — Варіант 1

## Що реалізовано

- симуляція **6 вузлів мережі** з оновленням потоку даних кожні 4 секунди;
- **rolling window analytics** для частоти, напруги, THD та сумарного навантаження;
- **Complex Event Processing**:
  - peak demand detection;
  - voltage sag / swell detection;
  - harmonic distortion monitoring;
  - islanding suspicion;
  - correlated instability detection;
- **Demand-Response**:
  - пріоритетне відключення некритичних навантажень;
  - балансування навантаження між зонами;
  - захист критичних вузлів;
- **Emergency Shutdown Logic**:
  - manual stop;
  - cascade failure prevention;
  - staged recovery sequence.

## Архітектура smart grid

### Вузли

1. **Node 1 — Hospital** (critical, не відключається автоматично)
2. **Node 2 — Water Pump** (high priority)
3. **Node 3 — Data Center** (high priority)
4. **Node 4 — HVAC Block** (medium priority)
5. **Node 5 — EV Chargers** (low priority)
6. **Node 6 — Street Lighting** (lowest priority)

### Зони

- **Zone A**: Node 1, Node 2
- **Zone B**: Node 3, Node 4
- **Zone C**: Node 5, Node 6

### Потік обробки

1. Rule `grid_simulator.js` генерує телеметрію.
2. Rule `grid_stream_analytics.js` формує sliding windows і виконує CEP.
3. Rule `grid_emergency_control.js` приймає рішення про shed / emergency / recovery.
4. Дані зберігаються через **MapDB persistence** для відновлення стану.

## Demand-response алгоритм

Система обчислює:

- сумарне навантаження мережі;
- дисбаланс по зонах;
- коротке ковзне середнє навантаження;
- severity-показник нестабільності.

### Стратегія load shedding

При перевищенні `Grid_Load_Limit` або при критичному відхиленні частоти:

1. перевіряється стан вузлів у порядку пріоритету;
2. першими відключаються:
   - Node 6 (Street Lighting)
   - Node 5 (EV Chargers)
   - Node 4 (HVAC)
3. Node 1 не вимикається автоматично;
4. після стабілізації виконується **послідовне відновлення** навантажень.

## Stability criteria

Мережа вважається стабільною, якщо одночасно виконуються умови:

- частота в діапазоні **49.50–50.50 Hz**;
- напруга вузлів у діапазоні **207–253 V**;
- THD не перевищує **8%**;
- дисбаланс між зонами нижчий за поріг;
- немає комбінації ознак islanding.

### Рівні стану

- `NORMAL` — усе в межах норми;
- `WARNING` — є локальні відхилення або перевантаження;
- `DR_ACTIVE` — активовано demand-response;
- `CRITICAL` — високий ризик каскадної аварії;
- `RECOVERY` — виконується покрокове відновлення.

## Emergency procedures

### 1. Manual emergency stop
Користувач перемикає `Emergency_Stop` у `ON`, після чого всі некритичні вузли вимикаються негайно.

### 2. Cascade failure prevention
Якщо частота падає нижче `49.20 Hz` або фіксується корельована критична подія, правило переводить систему в `CRITICAL` і запускає аварійне розвантаження.

### 3. Recovery sequencing
Після команди `Recovery_Request = ON` система поетапно вмикає вузли з інтервалом, починаючи з важливіших і завершуючи некритичними.

## Як запустити
У терміналі виконай:

```bash
docker compose up -d
```

Відкрий OpenHAB: `http://localhost:8080`
Дочекайся першого старту контейнера.
У Basic UI використовуй sitemap `grid`.
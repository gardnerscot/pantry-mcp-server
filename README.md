# 🍳 Pantry & Recipe MCP Server

An MCP (Model Context Protocol) server for managing your pantry inventory, generating recipes with Ollama AI, and cooking timers.

## Features

### Pantry Management
- **Add items** with quantity, unit, category, location, and expiry dates
- **List items** with filters (category, location, expiring soon)
- **Search pantry** for specific items
- **Update quantities** when you use ingredients
- **Expiry tracking** - never waste food again!

### Recipe Intelligence
- **AI recipe generation** using Ollama - creates recipes from your pantry
- **Save favorites** to your personal collection
- **Browse recipes** by ingredient, tag, or search
- **Smart suggestions** for items expiring soon

### Cooking Timers
- **Create timers** for any cooking task
- **Auto-start or manual start** — auto-start timers transition to "running" immediately
- **Multiple timers** running simultaneously
- **Server restart resilience** — running timers are re-scheduled on startup
- **Completion logging** to `/tmp/pantry-timers.log` — use with a terminal watcher for audio alerts
- **Poll timers** with `timer_check` for completion status

## Installation

```bash
# Install dependencies
npm install

# Or run directly
node index.js
```

## MCP Configuration

Add to your MCP settings (e.g., for Claude Desktop or OllamaChat):

```json
{
  "mcpServers": {
    "pantry": {
      "command": "node",
      "args": ["/path/to/pantry-mcp-server/index.js"]
    }
  }
}
```

## Available Tools

### Pantry Tools
- `pantry_add_item` - Add new item to pantry
- `pantry_list_items` - List inventory with filters
- `pantry_update_quantity` - Update item quantity
- `pantry_remove_item` - Remove item
- `pantry_search` - Search by name

### Recipe Tools
- `recipe_generate_from_pantry` - Generate recipe using Ollama AI
- `recipe_save` - Save recipe to collection
- `recipe_list` - Browse saved recipes
- `recipe_get_by_id` - Get recipe details
- `recipe_get_expiring_suggestions` - Recipes for expiring items

### Timer Tools
- `timer_create` - Create a cooking timer (auto-start fires native notification)
- `timer_list` - View active timers
- `timer_start` - Start a timer (schedules notification)
- `timer_check` - Poll a timer or find all completed timers
- `timer_delete` - Delete a timer (cancels notification)

## Usage Examples

### Smart Date Parsing
The `pantry_add_item` tool now accepts natural language dates:
- `"2026-12-25"` — exact date
- `"12/25/2026"` — MM/DD/YYYY
- `"tomorrow"` — +1 day
- `"next Friday"` — next occurrence of Friday
- `"in 3 days"` — relative offset
- `"2 weeks"` — relative offset in weeks

### Add Items to Pantry
```json
{
  "name": "pantry_add_item",
  "arguments": {
    "name": "Chicken Breast",
    "quantity": 2,
    "unit": "lbs",
    "category": "meat",
    "location": "fridge",
    "expiryDate": "2025-05-15"
  }
}
```

### Generate a Recipe
```json
{
  "name": "recipe_generate_from_pantry",
  "arguments": {
    "style": "Italian",
    "mealType": "dinner",
    "maxTime": 30
  }
}
```

### Create a Timer
```json
{
  "name": "timer_create",
  "arguments": {
    "name": "Pasta",
    "durationMinutes": 10,
    "autoStart": true
  }
}
```

### Check a Timer
```json
{
  "name": "timer_check",
  "arguments": {
    "id": "timer-uuid-here"
  }
}
```

### Find All Completed Timers
```json
{
  "name": "timer_check",
  "arguments": {}
}
```

## Database

Uses SQLite for persistent storage:
- `pantry.db` - Created automatically on first run
- Tables: `pantry_items`, `recipes`, `timers`

## Requirements

- Node.js 18+
- Ollama running locally (default: http://127.0.0.1:11434)

## Integration with OllamaChat

This server works seamlessly with the OllamaChat iOS/Mac app! The built-in tools can call these functions directly through the MCP bridge server.

## License

MIT

## Audio Alerts

Timers complete and log to `/tmp/pantry-timers.log`. macOS 26 blocks audio output from launchd-spawned processes, so native notifications aren't available from the server directly.

To hear a ping + spoken announcement when timers fire, run this in a terminal:

```bash
tail -f /tmp/pantry-timers.log | while read line; do
  afplay /System/Library/Sounds/Ping.aiff
  say "$(echo $line | cut -d: -f2-)"
done
```

For in-app notifications, integrate timer checks into your client app (e.g., OllamaChat polling `timer_check`).
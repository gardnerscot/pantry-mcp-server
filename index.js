#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { v4 as uuidv4 } from 'uuid';
import { exec } from 'child_process';
import Database from './database.js';
import OllamaClient from './ollama-client.js';

const db = new Database();
const ollama = new OllamaClient();

// In-memory map of active timer IDs → setTimeout handles
const activeTimers = new Map();

// ==================== NOTIFICATION UTILITY ====================

function sendNotification(title, body, sound = 'default') {
  // Write to log file. Audio can't be played from launchd-spawned processes on macOS 26.
  // A watcher script running in a terminal session picks these up and plays sounds.
  exec(`echo '${title}: ${body}' >> /tmp/pantry-timers.log`, () => {});
}

function scheduleTimerNotification(timerId, timerName, durationSeconds) {
  // Cancel any existing notification for this timer
  cancelTimerNotification(timerId);
  
  const handle = setTimeout(async () => {
    try {
      await db.updateTimerStatus(timerId, 'completed');
      const endTime = new Date().toISOString();
      await db.markTimerEnded(timerId, endTime);
      sendNotification('⏱ Timer Done', `${timerName} is ready!`);
      activeTimers.delete(timerId);
    } catch (err) {
      console.error('[timer] Notification callback failed:', err.message);
    }
  }, durationSeconds * 1000);
  
  activeTimers.set(timerId, handle);
}

function cancelTimerNotification(timerId) {
  if (activeTimers.has(timerId)) {
    clearTimeout(activeTimers.get(timerId));
    activeTimers.delete(timerId);
  }
}

// ==================== DATE PARSING ====================

function parseExpiryDate(input) {
  if (!input || typeof input !== 'string') return null;
  
  // Already YYYY-MM-DD?
  if (/^\d{4}-\d{2}-\d{2}$/.test(input.trim())) return input.trim();
  
  // Already MM/DD/YYYY?
  const slashMatch = input.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slashMatch) {
    const [_, m, d, y] = slashMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  
  const now = new Date();
  const lower = input.trim().toLowerCase();
  
  // "in N days" / "in N day"
  const inDaysMatch = lower.match(/^in\s+(\d+)\s+days?$/);
  if (inDaysMatch) {
    const d = new Date(now);
    d.setDate(d.getDate() + parseInt(inDaysMatch[1]));
    return d.toISOString().split('T')[0];
  }
  
  // "next <dayname>"
  const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const nextDayMatch = lower.match(/^next\s+(\w+)$/);
  if (nextDayMatch) {
    const targetDay = days.indexOf(nextDayMatch[1]);
    if (targetDay >= 0) {
      const today = now.getDay();
      const daysUntil = (targetDay - today + 7) % 7 || 7; // at least 7 if same day
      const d = new Date(now);
      d.setDate(d.getDate() + daysUntil);
      return d.toISOString().split('T')[0];
    }
  }
  
  // "N weeks" / "N week"
  const weeksMatch = lower.match(/^(\d+)\s+weeks?$/);
  if (weeksMatch) {
    const d = new Date(now);
    d.setDate(d.getDate() + parseInt(weeksMatch[1]) * 7);
    return d.toISOString().split('T')[0];
  }
  
  // "tomorrow"
  if (lower === 'tomorrow') {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    return d.toISOString().split('T')[0];
  }
  
  // "today"
  if (lower === 'today') {
    return now.toISOString().split('T')[0];
  }
  
  // Fallback: try native Date parse
  const parsed = new Date(input);
  if (!isNaN(parsed.getTime())) {
    return parsed.toISOString().split('T')[0];
  }
  
  return null; // unrecognized
}

// Create MCP server
const server = new McpServer({
  name: 'pantry-mcp-server',
  version: '1.0.0',
});

// Helper function to calculate smart expiry date based on category
function calculateSmartExpiry(category, location) {
  const now = new Date();
  const year = now.getFullYear();
  
  // Days to add based on category and location
  const shelfLife = {
    'meat': { 'fridge': 5, 'freezer': 180, 'pantry': 2 },
    'poultry': { 'fridge': 2, 'freezer': 180, 'pantry': 1 },
    'seafood': { 'fridge': 2, 'freezer': 90, 'pantry': 1 },
    'dairy': { 'fridge': 14, 'freezer': 90, 'pantry': 1 },
    'eggs': { 'fridge': 21, 'freezer': 0, 'pantry': 7 },
    'produce': { 'fridge': 14, 'freezer': 90, 'pantry': 5 },
    'bread': { 'fridge': 14, 'freezer': 90, 'pantry': 7 },
    'grains': { 'fridge': 180, 'freezer': 365, 'pantry': 365 },
    'canned': { 'fridge': 365, 'freezer': 365, 'pantry': 730 },
    'general': { 'fridge': 30, 'freezer': 90, 'pantry': 90 }
  };
  
  const cat = (category || 'general').toLowerCase();
  const loc = (location || 'pantry').toLowerCase();
  
  const daysToAdd = shelfLife[cat]?.[loc] || shelfLife['general'][loc] || 30;
  
  const expiry = new Date();
  expiry.setDate(expiry.getDate() + daysToAdd);
  return expiry.toISOString().split('T')[0]; // YYYY-MM-DD
}

// ==================== PANTRY TOOLS ====================

server.tool(
  'pantry_add_item',
  {
    name: z.string().describe('Name of the item'),
    quantity: z.number().describe('Amount of the item'),
    unit: z.string().describe('Unit (e.g., cups, lbs, pieces)'),
    category: z.string().optional().describe('Category (e.g., produce, dairy, meat, grains)'),
    location: z.string().optional().describe('Storage location (fridge, freezer, or pantry). IMPORTANT: Ask user if not specified for perishables like meat, dairy, produce.'),
    expiryDate: z.string().optional().describe('Expiration date (YYYY-MM-DD). Auto-calculated based on category and location if not provided.'),
    notes: z.string().describe('Additional notes including storage location confirmation')
  },
  async (args) => {
    // Check if storage location is needed for perishables
    const perishables = ['meat', 'poultry', 'seafood', 'dairy', 'eggs', 'produce'];
    const needsLocation = perishables.includes(args.category?.toLowerCase()) || 
                          args.name?.toLowerCase().match(/meat|chicken|beef|pork|fish|milk|cheese|egg|vegetable|fruit|produce|dairy/);
    
    // If location is not provided for perishables, ask the user
    if (!args.location && needsLocation) {
      return {
        content: [{
          type: 'text',
          text: `📍 Storage Location Needed: Where did you put the ${args.name}? Please specify 'fridge', 'freezer', or 'pantry' so I can calculate the correct expiration date.\n\nPerishable items like ${args.name} need proper storage to stay fresh!`
        }]
      };
    }
    
    // Auto-detect category from item name if not provided
    let category = args.category;
    if (!category) {
      const name = args.name.toLowerCase();
      if (name.match(/chicken|turkey|duck|poultry/)) category = 'poultry';
      else if (name.match(/beef|pork|steak|burger|hotdog|sausage|bacon|ham/)) category = 'meat';
      else if (name.match(/fish|shrimp|salmon|tuna|cod|seafood/)) category = 'seafood';
      else if (name.match(/milk|cheese|butter|cream|yogurt/)) category = 'dairy';
      else if (name.match(/egg/)) category = 'eggs';
      else if (name.match(/bread|bun|roll/)) category = 'bread';
      else if (name.match(/rice|pasta|flour|oat|cereal/)) category = 'grains';
      else if (name.match(/apple|banana|tomato|lettuce|onion|carrot|vegetable|fruit/)) category = 'produce';
      else category = 'general';
    }
    
    // Parse or calculate expiry date
    let expiryDate;
    if (args.expiryDate) {
      const parsed = parseExpiryDate(args.expiryDate);
      if (parsed) {
        expiryDate = parsed;
      } else {
        return {
          content: [{
            type: 'text',
            text: `❌ Could not understand expiry date "${args.expiryDate}". Please use YYYY-MM-DD, MM/DD/YYYY, "in 3 days", "next Friday", or "tomorrow".`
          }]
        };
      }
    } else {
      expiryDate = calculateSmartExpiry(category, args.location);
    }
    
    const item = {
      id: uuidv4(),
      name: args.name,
      quantity: args.quantity,
      unit: args.unit,
      category: category,
      location: args.location,
      expiryDate: expiryDate,
      notes: args.notes
    };
    await db.addPantryItem(item);
    
    let locationMsg = '';
    if (args.location) {
      locationMsg = ` Stored in ${args.location}.`;
    }
    
    return {
      content: [{
        type: 'text',
        text: `✅ Added ${args.quantity} ${args.unit} of ${args.name} to pantry.${locationMsg} Expires: ${expiryDate} (Category: ${category})`
      }]
    };
  }
);

server.tool(
  'pantry_list_items',
  {
    category: z.string().optional().describe('Filter by category'),
    location: z.string().optional().describe('Filter by storage location'),
    expiringSoon: z.boolean().optional().describe('Show only items expiring soon'),
    days: z.number().optional().describe('Days to consider "soon" for expiring items'),
    search: z.string().optional().describe('Search by name')
  },
  async (args) => {
    const items = await db.getPantryItems({
      category: args.category,
      location: args.location,
      expiringSoon: args.expiringSoon,
      days: args.days,
      search: args.search
    });
    
    if (items.length === 0) {
      return { content: [{ type: 'text', text: 'No items found in pantry.' }] };
    }
    
    const formatted = items.map(i => 
      `• ${i.name}: ${i.quantity} ${i.unit} (${i.location})${i.expiry_date ? ` - Expires: ${i.expiry_date}` : ''}`
    ).join('\n');
    
    return { content: [{ type: 'text', text: `Pantry Items:\n${formatted}` }] };
  }
);

server.tool(
  'pantry_update_quantity',
  {
    id: z.string().describe('Item ID'),
    quantity: z.number().describe('New quantity')
  },
  async (args) => {
    await db.updatePantryQuantity(args.id, args.quantity);
    return { content: [{ type: 'text', text: `Updated quantity to ${args.quantity}` }] };
  }
);

server.tool(
  'pantry_remove_item',
  {
    id: z.string().describe('Item ID to remove')
  },
  async (args) => {
    await db.removePantryItem(args.id);
    return { content: [{ type: 'text', text: 'Item removed from pantry.' }] };
  }
);

server.tool(
  'pantry_search',
  {
    query: z.string().describe('Search term')
  },
  async (args) => {
    const results = await db.getPantryItems({ search: args.query });
    if (results.length === 0) {
      return { content: [{ type: 'text', text: `No items matching "${args.query}" found.` }] };
    }
    const formatted = results.map(i => `• ${i.name}: ${i.quantity} ${i.unit}`).join('\n');
    return { content: [{ type: 'text', text: `Found:\n${formatted}` }] };
  }
);

// ==================== RECIPE TOOLS ====================

server.tool(
  'recipe_generate_from_pantry',
  {
    style: z.string().optional().describe('Cuisine style (e.g., Italian, Asian, American)'),
    mealType: z.string().optional().describe('Type of meal (breakfast, lunch, dinner, snack)'),
    maxTime: z.number().optional().describe('Maximum cooking time in minutes'),
    dietary: z.string().optional().describe('Dietary restrictions (e.g., vegetarian, keto, gluten-free)'),
    model: z.string().optional().describe('Ollama model to use (default: llama3.2)')
  },
  async (args) => {
    const items = await db.getPantryItems();
    if (items.length === 0) {
      return { content: [{ type: 'text', text: 'Pantry is empty! Add some items first.' }] };
    }
    
    const recipe = await ollama.generateRecipe(items, {
      style: args.style,
      mealType: args.mealType,
      maxTime: args.maxTime,
      dietary: args.dietary,
      model: args.model
    });
    
    const ingredients = recipe.ingredients.map(i => 
      `• ${i.quantity} ${i.name}${i.notes ? ` (${i.notes})` : ''}`
    ).join('\n');
    
    const instructions = recipe.instructions.map((step, idx) => 
      `${idx + 1}. ${step}`
    ).join('\n');
    
    return {
      content: [{
        type: 'text',
        text: `🍳 ${recipe.name}\n\n${recipe.description}\n\n⏱ Prep: ${recipe.prepTime}min | Cook: ${recipe.cookTime}min | Serves: ${recipe.servings}\n\n📋 Ingredients:\n${ingredients}\n\n👨‍🍳 Instructions:\n${instructions}\n\n🏷 Tags: ${recipe.tags.join(', ')}`
      }]
    };
  }
);

server.tool(
  'recipe_save',
  {
    name: z.string().describe('Recipe name'),
    description: z.string().optional().describe('Brief description'),
    ingredients: z.array(z.any()).describe('List of ingredients'),
    instructions: z.array(z.string()).describe('Cooking steps'),
    prepTime: z.number().optional().describe('Prep time in minutes'),
    cookTime: z.number().optional().describe('Cook time in minutes'),
    servings: z.number().optional().describe('Number of servings'),
    tags: z.array(z.string()).optional().describe('Tags for the recipe')
  },
  async (args) => {
    const recipe = {
      id: uuidv4(),
      name: args.name,
      description: args.description,
      ingredients: args.ingredients,
      instructions: args.instructions,
      prepTime: args.prepTime,
      cookTime: args.cookTime,
      servings: args.servings,
      tags: args.tags
    };
    await db.saveRecipe(recipe);
    return { content: [{ type: 'text', text: `Saved recipe "${args.name}" to your collection!` }] };
  }
);

server.tool(
  'recipe_list',
  {
    ingredient: z.string().optional().describe('Filter by ingredient'),
    tag: z.string().optional().describe('Filter by tag'),
    search: z.string().optional().describe('Search by name or description')
  },
  async (args) => {
    const recipes = await db.getRecipes({
      ingredient: args.ingredient,
      tag: args.tag,
      search: args.search
    });
    
    if (recipes.length === 0) {
      return { content: [{ type: 'text', text: 'No recipes found.' }] };
    }
    
    const formatted = recipes.map(r => 
      `• ${r.name} (${r.cookTime || '?'} min) - ⭐ ${r.rating || 0}/5`
    ).join('\n');
    
    return { content: [{ type: 'text', text: `Recipes:\n${formatted}` }] };
  }
);

server.tool(
  'recipe_get_by_id',
  {
    id: z.string().describe('Recipe ID')
  },
  async (args) => {
    const recipe = await db.getRecipeById(args.id);
    if (!recipe) {
      return { content: [{ type: 'text', text: 'Recipe not found.' }] };
    }
    
    const ingredients = recipe.ingredients.map(i => `• ${i.quantity} ${i.name}`).join('\n');
    const instructions = recipe.instructions.map((step, idx) => `${idx + 1}. ${step}`).join('\n');
    
    return {
      content: [{
        type: 'text',
        text: `🍳 ${recipe.name}\n\n${recipe.description}\n\n⏱ Prep: ${recipe.prepTime}min | Cook: ${recipe.cookTime}min\n\n📋 Ingredients:\n${ingredients}\n\n👨‍🍳 Instructions:\n${instructions}`
      }]
    };
  }
);

server.tool(
  'recipe_get_expiring_suggestions',
  {
    days: z.number().optional().describe('Days to consider expiring soon (default: 7)')
  },
  async (args) => {
    const expiringItems = await db.getPantryItems({ 
      expiringSoon: true, 
      days: args.days || 7 
    });
    
    if (expiringItems.length === 0) {
      return { content: [{ type: 'text', text: 'No items expiring soon! All good.' }] };
    }
    
    const suggestions = await ollama.suggestRecipesFromExpiring(expiringItems);
    
    const formatted = suggestions.map(s => 
      `🍽 ${s.name}\n   Why: ${s.why}\n   Uses: ${s.key_ingredients.join(', ')}\n   How: ${s.quick_description}`
    ).join('\n\n');
    
    return { content: [{ type: 'text', text: `Quick Recipe Ideas for Expiring Items:\n\n${formatted}` }] };
  }
);

// ==================== TIMER TOOLS ====================

server.tool(
  'timer_create',
  {
    name: z.string().describe('Timer name (e.g., "Chicken in oven")'),
    durationMinutes: z.number().optional().describe('Duration in minutes'),
    durationSeconds: z.number().optional().describe('Duration in seconds (alternative to minutes)'),
    notes: z.string().optional().describe('Additional notes'),
    autoStart: z.boolean().optional().describe('Start timer immediately')
  },
  async (args) => {
    const durationSeconds = args.durationSeconds || (args.durationMinutes * 60);
    const timer = {
      id: uuidv4(),
      name: args.name,
      durationSeconds,
      startTime: args.autoStart ? new Date().toISOString() : null,
      notes: args.notes
    };
    await db.createTimer(timer);
    
    if (args.autoStart) {
      await db.updateTimerStatus(timer.id, 'running');
      scheduleTimerNotification(timer.id, args.name, durationSeconds);
    }
    
    const endTime = new Date(Date.now() + durationSeconds * 1000).toLocaleTimeString();
    return { content: [{ type: 'text', text: `Timer "${args.name}" created. ${args.autoStart ? `Ends at ${endTime} — notification will fire.` : 'Ready to start.'}` }] };
  }
);

server.tool(
  'timer_list',
  {
    status: z.string().optional().describe('Filter by status (pending, running, completed)')
  },
  async (args) => {
    const timers = await db.getTimers(args.status);
    if (timers.length === 0) {
      return { content: [{ type: 'text', text: 'No timers.' }] };
    }
    
    const formatted = timers.map(t => {
      const remaining = t.end_time ? Math.max(0, Math.ceil((new Date(t.end_time) - Date.now()) / 1000)) : t.duration_seconds;
      const mins = Math.floor(remaining / 60);
      const secs = remaining % 60;
      return `⏱ ${t.name}: ${mins}:${secs.toString().padStart(2, '0')} (${t.status})`;
    }).join('\n');
    
    return { content: [{ type: 'text', text: `Timers:\n${formatted}` }] };
  }
);

server.tool(
  'timer_start',
  {
    id: z.string().describe('Timer ID')
  },
  async (args) => {
    const timers = await db.getTimers();
    const targetTimer = timers.find(t => t.id === args.id);
    if (!targetTimer) {
      return { content: [{ type: 'text', text: 'Timer not found.' }] };
    }
    
    const endTime = new Date(Date.now() + targetTimer.duration_seconds * 1000);
    await db.updateTimerStatus(args.id, 'running');
    
    scheduleTimerNotification(args.id, targetTimer.name, targetTimer.duration_seconds);
    
    return { content: [{ type: 'text', text: `Timer "${targetTimer.name}" started! Ends at ${endTime.toLocaleTimeString()} — notification will fire.` }] };
  }
);

server.tool(
  'timer_check',
  {
    id: z.string().optional().describe('Check a specific timer ID')
  },
  async (args) => {
    if (args.id) {
      const timers = await db.getTimers();
      const t = timers.find(t => t.id === args.id);
      if (!t) return { content: [{ type: 'text', text: 'Timer not found.' }] };
      
      if (t.status === 'completed') {
        return { content: [{ type: 'text', text: `⏱ Timer "${t.name}" has completed!` }] };
      }
      
      const remaining = t.end_time ? Math.max(0, Math.ceil((new Date(t.end_time) - Date.now()) / 1000)) : t.duration_seconds;
      const mins = Math.floor(remaining / 60);
      const secs = remaining % 60;
      
      if (remaining <= 0 && t.status === 'running') {
        await db.updateTimerStatus(t.id, 'completed');
        return { content: [{ type: 'text', text: `⏱ Timer "${t.name}" has completed!` }] };
      }
      
      return { content: [{ type: 'text', text: `⏱ Timer "${t.name}": ${mins}:${secs.toString().padStart(2, '0')} remaining (${t.status})` }] };
    }
    
    // Check all running timers for completion
    const timers = await db.getTimers('running');
    const completed = [];
    
    for (const t of timers) {
      if (t.end_time) {
        const remaining = Math.ceil((new Date(t.end_time) - Date.now()) / 1000);
        if (remaining <= 0) {
          await db.updateTimerStatus(t.id, 'completed');
          completed.push(t.name);
        }
      }
    }
    
    if (completed.length === 0) {
      return { content: [{ type: 'text', text: 'No timers have completed.' }] };
    }
    
    return { content: [{ type: 'text', text: `⏱ Completed timers: ${completed.join(', ')}` }] };
  }
);

server.tool(
  'timer_delete',
  {
    id: z.string().describe('Timer ID')
  },
  async (args) => {
    cancelTimerNotification(args.id);
    await db.deleteTimer(args.id);
    return { content: [{ type: 'text', text: 'Timer deleted.' }] };
  }
);

// Start server
async function main() {
  // Re-schedule or complete any running timers from before restart
  const runningTimers = await db.getTimers('running');
  for (const t of runningTimers) {
    const remaining = Math.ceil((new Date(t.end_time) - Date.now()) / 1000);
    if (remaining > 0) {
      scheduleTimerNotification(t.id, t.name, remaining);
      console.error(`[startup] Re-scheduled timer "${t.name}" — fires in ${remaining}s`);
    } else {
      // Timer expired while server was down — complete it
      await db.updateTimerStatus(t.id, 'completed');
      await db.markTimerEnded(t.id, t.end_time);
      sendNotification('⏱ Missed Timer', `"${t.name}" completed while I was restarting.`);
      console.error(`[startup] Completed expired timer "${t.name}"`);
    }
  }
  
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('Pantry MCP Server running on stdio');
}

main().catch(console.error);

// Cleanup on exit
function cleanup() {
  // Clear all active timer notifications
  for (const [id, handle] of activeTimers) {
    clearTimeout(handle);
  }
  activeTimers.clear();
  db.close();
}

process.on('SIGINT', () => {
  cleanup();
  process.exit(0);
});

process.on('SIGTERM', () => {
  cleanup();
  process.exit(0);
});
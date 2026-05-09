import sqlite3 from 'sqlite3';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const DB_PATH = join(__dirname, 'pantry.db');

class Database {
  constructor() {
    this.db = new sqlite3.Database(DB_PATH);
    this.init();
  }

  init() {
    this.db.serialize(() => {
      // Pantry items table
      this.db.run(`
        CREATE TABLE IF NOT EXISTS pantry_items (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          quantity REAL NOT NULL,
          unit TEXT NOT NULL,
          category TEXT DEFAULT 'general',
          location TEXT DEFAULT 'pantry',
          expiry_date DATE,
          date_added DATETIME DEFAULT CURRENT_TIMESTAMP,
          notes TEXT
        )
      `);

      // Recipes table
      this.db.run(`
        CREATE TABLE IF NOT EXISTS recipes (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT,
          ingredients TEXT NOT NULL,
          instructions TEXT NOT NULL,
          prep_time INTEGER,
          cook_time INTEGER,
          servings INTEGER,
          rating INTEGER DEFAULT 0,
          tags TEXT,
          source TEXT DEFAULT 'ai_generated',
          date_created DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Recipe-ingredient junction table
      this.db.run(`
        CREATE TABLE IF NOT EXISTS recipe_ingredients (
          recipe_id TEXT,
          ingredient_name TEXT,
          quantity TEXT,
          FOREIGN KEY (recipe_id) REFERENCES recipes(id)
        )
      `);

      // Timers table
      this.db.run(`
        CREATE TABLE IF NOT EXISTS timers (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          duration_seconds INTEGER NOT NULL,
          start_time DATETIME,
          end_time DATETIME,
          status TEXT DEFAULT 'pending',
          notes TEXT
        )
      `);
    });
  }

  // Pantry methods
  async addPantryItem(item) {
    return new Promise((resolve, reject) => {
      const sql = `
        INSERT INTO pantry_items (id, name, quantity, unit, category, location, expiry_date, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `;
      this.db.run(sql, [
        item.id, item.name, item.quantity, item.unit,
        item.category || 'general', item.location || 'pantry',
        item.expiryDate || null, item.notes || null
      ], function(err) {
        if (err) reject(err);
        else resolve({ id: item.id, changes: this.changes });
      });
    });
  }

  async getPantryItems(filters = {}) {
    return new Promise((resolve, reject) => {
      let sql = 'SELECT * FROM pantry_items WHERE 1=1';
      const params = [];

      if (filters.category) {
        sql += ' AND category = ?';
        params.push(filters.category);
      }
      if (filters.location) {
        sql += ' AND location = ?';
        params.push(filters.location);
      }
      if (filters.expiringSoon) {
        sql += ' AND expiry_date <= date("now", "+" || ? || " days")';
        params.push(filters.days || 7);
      }
      if (filters.search) {
        sql += ' AND name LIKE ?';
        params.push(`%${filters.search}%`);
      }

      sql += ' ORDER BY expiry_date ASC, name ASC';

      this.db.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });
  }

  async updatePantryQuantity(id, quantity) {
    return new Promise((resolve, reject) => {
      const sql = 'UPDATE pantry_items SET quantity = ? WHERE id = ?';
      this.db.run(sql, [quantity, id], function(err) {
        if (err) reject(err);
        else resolve({ changes: this.changes });
      });
    });
  }

  async removePantryItem(id) {
    return new Promise((resolve, reject) => {
      const sql = 'DELETE FROM pantry_items WHERE id = ?';
      this.db.run(sql, [id], function(err) {
        if (err) reject(err);
        else resolve({ changes: this.changes });
      });
    });
  }

  // Recipe methods
  async saveRecipe(recipe) {
    return new Promise((resolve, reject) => {
      const sql = `
        INSERT INTO recipes (id, name, description, ingredients, instructions, prep_time, cook_time, servings, tags, source)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;
      this.db.run(sql, [
        recipe.id, recipe.name, recipe.description,
        JSON.stringify(recipe.ingredients),
        JSON.stringify(recipe.instructions),
        recipe.prepTime || null,
        recipe.cookTime || null,
        recipe.servings || null,
        JSON.stringify(recipe.tags || []),
        recipe.source || 'ai_generated'
      ], function(err) {
        if (err) reject(err);
        else resolve({ id: recipe.id, changes: this.changes });
      });
    });
  }

  async getRecipes(filters = {}) {
    return new Promise((resolve, reject) => {
      let sql = 'SELECT * FROM recipes WHERE 1=1';
      const params = [];

      if (filters.ingredient) {
        sql += ' AND ingredients LIKE ?';
        params.push(`%${filters.ingredient}%`);
      }
      if (filters.tag) {
        sql += ' AND tags LIKE ?';
        params.push(`%${filters.tag}%`);
      }
      if (filters.search) {
        sql += ' AND (name LIKE ? OR description LIKE ?)';
        params.push(`%${filters.search}%`, `%${filters.search}%`);
      }

      sql += ' ORDER BY rating DESC, date_created DESC';

      this.db.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else {
          const parsed = rows.map(r => ({
            ...r,
            ingredients: JSON.parse(r.ingredients),
            instructions: JSON.parse(r.instructions),
            tags: JSON.parse(r.tags)
          }));
          resolve(parsed);
        }
      });
    });
  }

  async getRecipeById(id) {
    return new Promise((resolve, reject) => {
      this.db.get('SELECT * FROM recipes WHERE id = ?', [id], (err, row) => {
        if (err) reject(err);
        else if (row) {
          resolve({
            ...row,
            ingredients: JSON.parse(row.ingredients),
            instructions: JSON.parse(row.instructions),
            tags: JSON.parse(row.tags)
          });
        } else resolve(null);
      });
    });
  }

  // Timer methods
  async createTimer(timer) {
    return new Promise((resolve, reject) => {
      const sql = `
        INSERT INTO timers (id, name, duration_seconds, start_time, end_time, status, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `;
      const endTime = timer.startTime 
        ? new Date(new Date(timer.startTime).getTime() + timer.durationSeconds * 1000).toISOString()
        : null;
      
      this.db.run(sql, [
        timer.id, timer.name, timer.durationSeconds,
        timer.startTime || null, endTime,
        timer.status || 'pending', timer.notes || null
      ], function(err) {
        if (err) reject(err);
        else resolve({ id: timer.id });
      });
    });
  }

  async getTimers(status = null) {
    return new Promise((resolve, reject) => {
      let sql = 'SELECT * FROM timers';
      const params = [];
      
      if (status) {
        sql += ' WHERE status = ?';
        params.push(status);
      }
      
      sql += ' ORDER BY end_time ASC';
      
      this.db.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });
  }

  async updateTimerStatus(id, status) {
    return new Promise((resolve, reject) => {
      const sql = 'UPDATE timers SET status = ? WHERE id = ?';
      this.db.run(sql, [status, id], function(err) {
        if (err) reject(err);
        else resolve({ changes: this.changes });
      });
    });
  }

  async markTimerEnded(id, endTime) {
    return new Promise((resolve, reject) => {
      this.db.run('UPDATE timers SET end_time = ?, status = ? WHERE id = ?', [endTime, 'completed', id], function(err) {
        if (err) reject(err);
        else resolve({ changes: this.changes });
      });
    });
  }

  async deleteTimer(id) {
    return new Promise((resolve, reject) => {
      this.db.run('DELETE FROM timers WHERE id = ?', [id], function(err) {
        if (err) reject(err);
        else resolve({ changes: this.changes });
      });
    });
  }

  close() {
    this.db.close();
  }
}

export default Database;
// Ollama client for recipe generation
class OllamaClient {
  constructor(baseUrl = 'http://127.0.0.1:11434') {
    this.baseUrl = baseUrl;
  }

  async generateRecipe(pantryItems, preferences = {}) {
    const itemList = pantryItems.map(i => `${i.name} (${i.quantity} ${i.unit})`).join(', ');
    
    const prompt = `You are a creative chef. Create a recipe using ONLY these ingredients from my pantry: ${itemList}

${preferences.style ? `Style: ${preferences.style}` : ''}
${preferences.mealType ? `Meal type: ${preferences.mealType}` : ''}
${preferences.maxTime ? `Maximum cooking time: ${preferences.maxTime} minutes` : ''}
${preferences.dietary ? `Dietary restrictions: ${preferences.dietary}` : ''}

Provide the response in this exact JSON format:
{
  "name": "Recipe Name",
  "description": "Brief description",
  "ingredients": [
    {"name": "ingredient name", "quantity": "amount", "notes": "optional"}
  ],
  "instructions": ["step 1", "step 2", ...],
  "prepTime": minutes,
  "cookTime": minutes,
  "servings": number,
  "difficulty": "easy/medium/hard",
  "tags": ["tag1", "tag2"]
}

Make it delicious and practical!`;

    try {
      const response = await fetch(`${this.baseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: preferences.model || 'llama3.2',
          prompt: prompt,
          stream: false,
          format: 'json'
        })
      });

      const data = await response.json();
      return JSON.parse(data.response);
    } catch (error) {
      console.error('Ollama recipe generation failed:', error);
      throw error;
    }
  }

  async suggestRecipesFromExpiring(expiringItems) {
    const itemList = expiringItems.map(i => i.name).join(', ');
    
    const prompt = `These items in my pantry expire soon: ${itemList}. 
Suggest 3 quick recipe ideas that use these ingredients before they go bad.

Return JSON array:
[
  {
    "name": "Recipe name",
    "why": "Why this uses expiring items",
    "key_ingredients": ["item1", "item2"],
    "quick_description": "Brief how-to"
  }
]`;

    try {
      const response = await fetch(`${this.baseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'llama3.2',
          prompt: prompt,
          stream: false,
          format: 'json'
        })
      });

      const data = await response.json();
      return JSON.parse(data.response);
    } catch (error) {
      console.error('Ollama suggestion failed:', error);
      throw error;
    }
  }

  async generateShoppingList(recipeIngredients, pantryItems) {
    const pantryNames = pantryItems.map(i => i.name.toLowerCase());
    const needed = recipeIngredients.filter(ing => 
      !pantryNames.some(p => ing.name.toLowerCase().includes(p))
    );
    
    return needed;
  }
}

export default OllamaClient;
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { analyzeVehicleIssue } from '@/lib/gemini-ai';

export async function POST(req: NextRequest) {
    try {
        const session = await getServerSession(authOptions);
        if (!session) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { type, text, vehicleModel, image, mimeType } = await req.json();

        const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
        if (!GEMINI_API_KEY) {
            return NextResponse.json({ error: 'Gemini API key not configured on server' }, { status: 500 });
        }

        if (type === 'text') {
            const analysis = await analyzeVehicleIssue(text, vehicleModel);
            return NextResponse.json(analysis);
        }

        if (type === 'image') {
            const prompt = `Analyze this vehicle image and respond with ONLY valid JSON in this exact format:

{
  "description": "What you see in the image",
  "formattedIssue": "${vehicleModel} - Brief issue description",
  "category": "Body",
  "severity": "medium",
  "suggestedActions": ["Get professional inspection", "Document damage", "Check insurance coverage"],
  "possibleCauses": ["Impact damage", "Collision", "Accident"],
  "urgencyLevel": "Within 1 week",
  "estimatedCost": "₹15,000 - ₹50,000"
}

Vehicle: ${vehicleModel}
Analyze the damage and provide realistic repair estimates in Indian Rupees.`;

            const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-goog-api-key': GEMINI_API_KEY,
                },
                body: JSON.stringify({
                    contents: [{
                        parts: [
                            { text: prompt },
                            {
                                inline_data: {
                                    mime_type: mimeType,
                                    data: image // base64 data
                                }
                            }
                        ]
                    }],
                    generationConfig: {
                        temperature: 0.7,
                        topK: 40,
                        topP: 0.95,
                        maxOutputTokens: 2048,
                    }
                })
            });

            if (!response.ok) {
                const error = await response.text();
                console.error('Gemini API proxy error:', error);
                return NextResponse.json({ error: `Gemini API error: ${response.status}` }, { status: response.status });
            }

            const data = await response.json();
            const aiResponse = data.candidates?.[0]?.content?.parts?.[0]?.text;

            if (!aiResponse) {
                return NextResponse.json({ error: 'No response from Gemini API' }, { status: 500 });
            }

            // Strip markdown formatting if present
            let cleanResponse = aiResponse;
            if (cleanResponse.startsWith('```json')) {
                cleanResponse = cleanResponse.replace(/^```json\n?/, '').replace(/\n?```$/, '');
            } else if (cleanResponse.startsWith('```')) {
                cleanResponse = cleanResponse.replace(/^```\n?/, '').replace(/\n?```$/, '');
            }

            // Extract the JSON object robustly (from first { to last })
            const firstBrace = cleanResponse.indexOf('{');
            const lastBrace = cleanResponse.lastIndexOf('}');

            if (firstBrace === -1 || lastBrace === -1) {
                console.error('Failed to find JSON braces in AI string:', cleanResponse);
                return NextResponse.json({ error: 'Invalid JSON response from AI' }, { status: 500 });
            }

            const jsonString = cleanResponse.substring(firstBrace, lastBrace + 1);

            let analysis;
            try {
                analysis = JSON.parse(jsonString);
            } catch (e) {
                console.error('Failed to parse extracted JSON string initially:', jsonString);

                // Attempt to auto-complete truncated JSON string
                try {
                    // Try to fix common truncation issues by appending closing braces/quotes
                    let fixedString = jsonString;
                    if (fixedString.endsWith('",')) fixedString = fixedString.slice(0, -1) + '"}';
                    else if (fixedString.endsWith('"')) fixedString += '}';
                    else if (!fixedString.endsWith('}')) {
                        // Very rough heuristic to close string and object
                        const openQuotes = (fixedString.match(/"/g) || []).length;
                        if (openQuotes % 2 !== 0) fixedString += '"';

                        // Check for arrays
                        const openBrackets = (fixedString.match(/\[/g) || []).length;
                        const closeBrackets = (fixedString.match(/\]/g) || []).length;
                        for (let i = 0; i < (openBrackets - closeBrackets); i++) fixedString += ']';

                        fixedString += '}';
                    }

                    console.log('Attempting to parse fixed string:', fixedString);
                    analysis = JSON.parse(fixedString);
                } catch (err) {
                    console.error('Failed to parse fixed JSON string:', err);
                    return NextResponse.json({ error: 'Invalid JSON response from AI. The generation might have been cut off.' }, { status: 500 });
                }
            }

            return NextResponse.json(analysis);
        }

        return NextResponse.json({ error: 'Invalid request type' }, { status: 400 });

    } catch (error: any) {
        console.error('AI Proxy Route error:', error);
        return NextResponse.json({ error: error.message || 'Internal server error' }, { status: 500 });
    }
}

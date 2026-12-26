/** @type {import('tailwindcss').Config} */
module.exports = {
    content: [
        "./index.html",
        "./src/**/*.{js,ts,jsx,tsx}",
        "./app/**/*.{js,ts,jsx,tsx}",
        "./components/**/*.{js,ts,jsx,tsx}",
        "./packages/studio/src/**/*.{js,jsx}",
        "./packages/Open-AI-Design-Agent/packages/design-agent/src/**/*.{js,jsx}",
        "./packages/Open-Poe-AI/packages/agents/src/**/*.{js,jsx,ts,tsx}",
        "./packages/Vibe-Workflow/packages/workflow-builder/src/**/*.{js,jsx,ts,tsx}",
    ],
    theme: {
        extend: {
            colors: {
                primary: {
                    DEFAULT: '#22d3ee',
                    hover: '#06b6d4',
                },
                'app-bg': '#050607',
                'panel-bg': '#0a0c0e',
                'card-bg': '#101316',
                surface: {
                    1: '#0a0c0e',
                    2: '#101316',
                    3: '#161a1e',
                },
                ink: {
                    1: '#f3f6f8',
                    2: '#a9b3bc',
                    3: '#7e8993',
                },
                line: {
                    DEFAULT: '#1e2328',
                    strong: '#2c333a',
                },
                cyan: {
                    DEFAULT: '#22d3ee',
                    hi: '#67e8f9',
                    wash: 'rgba(34, 211, 238, 0.12)',
                    ink: '#041417',
                },
                secondary: '#a9b3bc',
                muted: '#7e8993',
                danger: '#ff6470',
            },
            fontFamily: {
                sans: ['var(--font-ui)', 'Inter', 'system-ui', '-apple-system', 'sans-serif'],
                mono: ['var(--font-mono)', 'JetBrains Mono', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
                serif: ['var(--font-serif)', 'Georgia', 'serif'],
            },
            borderRadius: {
                'xl': '1rem',
                '2xl': '1.5rem',
                '3xl': '2rem',
            },
            boxShadow: {
                'glow': '0 0 20px rgba(34, 211, 238, 0.4)',
                'glow-accent': '0 0 20px rgba(168, 85, 247, 0.4)',
                '3xl': '0 35px 60px -15px rgba(0, 0, 0, 0.8)',
            }
        },
    },
    plugins: [],
}

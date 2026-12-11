import os

# Define the project structure and boilerplate content
project_structure = {
    "post-analysis": [
        ("README.md", "# Post Analysis\n\nThis project analyzes trade data and generates reports/charts.\n"),
        ("pyproject.toml", "[tool.poetry]\nname = 'post-analysis'\nversion = '0.1.0'\ndescription = 'Trade post-analysis project'\nauthors = ['Your Name <you@example.com>']\n\n[tool.poetry.dependencies]\npython = '^3.10'\npandas = '*'\nmatplotlib = '*'\nopenpyxl = '*'\n\n[build-system]\nrequires = ['poetry-core']\nbuild-backend = 'poetry.core.masonry.api'\n"),
        (".gitignore", "# Python\n__pycache__/\n*.pyc\n.env\noutputs/\n"),
        (".env", "# Environment variables (example)\nAPI_KEY=your_api_key_here\n"),
        {"data": [
            {"raw": [("sample_trades.xlsx", "")]},
            "processed"
        ]},
        {"notebooks": [("01-explore-data.ipynb", "{\n \"cells\": [],\n \"metadata\": {},\n \"nbformat\": 4,\n \"nbformat_minor\": 5\n}")]},
        {"src": [
            {"post_analysis": [
                ("__init__.py", ""),
                ("config.py", '"""Central configuration settings."""\n\nA4_SIZE = (8.27, 11.69)  # inches\nDATE_FORMAT = "%Y-%m-%d"\nPLOT_STYLE = "ggplot"\n'),
                ("cli.py", '"""CLI entrypoint."""\nimport argparse\nfrom . import data_loader, processor\n\ndef main():\n    parser = argparse.ArgumentParser(description="Post Analysis CLI")\n    parser.add_argument("--input", help="Path to input Excel file", required=True)\n    args = parser.parse_args()\n    df = data_loader.load_excel(args.input)\n    results = processor.process(df)\n    print(results)\n\nif __name__ == "__main__":\n    main()\n'),
                ("data_loader.py", '"""Data loading utilities."""\nimport pandas as pd\n\ndef load_excel(path: str) -> pd.DataFrame:\n    """Load and validate Excel trades file."""\n    return pd.read_excel(path)\n'),
                ("processor.py", '"""Processing and analytics."""\nimport pandas as pd\n\ndef process(df: pd.DataFrame):\n    """Compute moving averages, P&L, etc."""\n    # Placeholder logic\n    return df.describe()\n'),
                ("charting.py", '"""Charting utilities using mplfinance."""\nimport mplfinance as mpf\n\ndef plot_candles(df):\n    mpf.plot(df, type="candle", style="charles")\n'),
                ("annotator.py", '"""Annotation helpers."""\n\ndef add_arrows(ax, buy_signals, sell_signals):\n    pass  # Add arrows to chart\n'),
                ("exporter.py", '"""Export charts and reports."""\n\ndef save_chart(fig, path):\n    fig.savefig(path)\n'),
                ("utils.py", '"""Utility helpers."""\nfrom datetime import datetime\n\ndef parse_date(date_str: str):\n    return datetime.strptime(date_str, "%Y-%m-%d")\n')
            ]}
        ]},
        {"tools": [("xml_to_excel_converter.py", '"""Convert XML trades to Excel."""\n\ndef convert(xml_path, excel_path):\n    pass  # Implement conversion logic\n')]},
        {"outputs": ["charts", "reports"]},
        {"examples": [("sample_output.pdf", "")]},
        {"tests": [
            ("test_data_loader.py", 'import pytest\nfrom src.post_analysis import data_loader\n\ndef test_load_excel():\n    assert callable(data_loader.load_excel)\n'),
            ("test_charting.py", 'import pytest\nfrom src.post_analysis import charting\n\ndef test_plot_candles():\n    assert callable(charting.plot_candles)\n')
        ]}
    ]
}


def create_structure(base_path, structure):
    """Recursively create directories and files with boilerplate content."""
    if isinstance(structure, dict):
        for folder, contents in structure.items():
            folder_path = os.path.join(base_path, folder)
            os.makedirs(folder_path, exist_ok=True)
            create_structure(folder_path, contents)
    elif isinstance(structure, list):
        for item in structure:
            if isinstance(item, dict):
                create_structure(base_path, item)
            else:
                # item can be tuple (filename, content) or string (folder)
                if isinstance(item, tuple):
                    filename, content = item
                    file_path = os.path.join(base_path, filename)
                    if not os.path.exists(file_path):
                        with open(file_path, "w") as f:
                            f.write(content)
                else:
                    folder_path = os.path.join(base_path, item)
                    os.makedirs(folder_path, exist_ok=True)


if __name__ == "__main__":
    create_structure(".", project_structure)
    print("✅ Full project structure with boilerplate created successfully!")

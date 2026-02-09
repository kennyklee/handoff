from setuptools import setup, find_packages

setup(
    name="handoff-sdk",
    version="0.1.0",
    description="Human-in-the-loop for AI browser agents",
    long_description=open("../README.md").read() if __import__("os").path.exists("../README.md") else "",
    long_description_content_type="text/markdown",
    author="Raccoon Labs",
    author_email="hello@raccoonlabs.ai",
    url="https://github.com/kennyklee/handoff",
    packages=find_packages(),
    python_requires=">=3.9",
    install_requires=[
        "websockets>=12.0",
    ],
    classifiers=[
        "Development Status :: 3 - Alpha",
        "Intended Audience :: Developers",
        "License :: OSI Approved :: MIT License",
        "Programming Language :: Python :: 3",
    ],
)

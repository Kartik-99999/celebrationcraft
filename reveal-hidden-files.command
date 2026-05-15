#!/bin/bash
# Double-click this file on Mac to reveal hidden files in Finder
# Then you'll see .env.example and .gitignore

# Show hidden files in Finder
defaults write com.apple.finder AppleShowAllFiles YES
killall Finder

echo "Hidden files are now visible in Finder."
echo "You will see .env.example and .gitignore in your celebrationcraft folder."
echo ""
echo "To hide them again later, run:"
echo "defaults write com.apple.finder AppleShowAllFiles NO && killall Finder"

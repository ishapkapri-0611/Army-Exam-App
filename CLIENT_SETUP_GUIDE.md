# Army Exam System - Client Setup Guide

## Overview
The Army Exam System consists of two desktop applications that run on the exam LAN:

- **Army Exam Invigilator** - Runs on the invigilator/proctor machine. Hosts the exam server, manages candidates, question papers, results and exports.
- **Army Exam Candidate** - Runs on each candidate machine. Connects to the invigilator machine and presents the exam.

## Requirements
- Windows 10 or later (64-bit)
- Both machines on the same local network (wired LAN recommended)
- No internet connection required

## Setup Steps

1. **Invigilator machine**
   - Copy the `Army-Exam-Invigilator-FAST` folder to the machine.
   - Run `Army Exam Invigilator.exe`.
   - Start the exam server from the application dashboard. Note the host IP/port shown on screen.

2. **Candidate machines**
   - Copy the `Army-Exam-Candidate-FAST` folder to each candidate machine.
   - Run `Army Exam Candidate.exe`.
   - The candidate app auto-discovers the invigilator server on the LAN. If discovery is blocked, enter the invigilator machine's IP address manually.

3. **Running the exam**
   - Register candidates on the invigilator app.
   - Candidates log in with their Army Number and proceed when the invigilator starts the exam.
   - Monitor progress in real time on the invigilator dashboard.
   - When finished, export results (DOCX/PDF) from the invigilator app.

## Troubleshooting
- **Candidate cannot connect:** verify both machines are on the same subnet and that Windows Firewall allows the application on private networks.
- **Server not discovered:** enter the invigilator IP manually on the candidate login screen.
- **Slow startup:** keep the application folder on a local drive, not a network share.

For licensing and third-party credits, see `LICENSE.txt` and `CREDITS_AND_ABOUT.md`.

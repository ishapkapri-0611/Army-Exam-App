class ExamController {
    constructor() {
        this.questions = [];
        this.currentQuestionIndex = 0;
        this.answers = new Map();
        this.markedQuestions = new Set();
        this.visitedQuestions = new Set();
        this.examTimer = null;
        this.examDuration = 60;
        this.examStartedByCandidate = false;
        this.isSubmitting = false;
        this.focusViolationCount = 0;
        this.lastViolationAt = 0;
        this.hasAppliedRemoteExamPayload = false;

        // Initialize SecurityManager with error handling
        try {
            if (typeof SecurityManager !== 'undefined') {
                this.securityManager = new SecurityManager();
            } else {
                console.error('SecurityManager class not found, creating fallback');
                this.securityManager = this.createFallbackSecurityManager();
            }
        } catch (error) {
            console.error('Error initializing SecurityManager:', error);
            this.securityManager = this.createFallbackSecurityManager();
        }

        this.autoSaveInterval = null;
        this.securityStatusInterval = null;
        this.init();
    }

    createFallbackSecurityManager() {
        return {
            startExamMonitoring: () => console.log('Security monitoring started (fallback)'),
            stopExamMonitoring: () => console.log('Security monitoring stopped (fallback)'),
            getSecurityReport: () => ({
                warnings: [],
                startTime: new Date().toISOString(),
                endTime: new Date().toISOString(),
                totalWarnings: 0,
                isMonitoring: false
            })
        };
    }

    async init() {
        // Never let optional security wiring prevent the examination payload or
        // instruction controls from initializing.
        this.setupExamStartListener();
        this.setupInstructionControls();
        this.setupKeyboardHelpers();
        try {
            this.setupViolationMonitoring();
        } catch (error) {
            console.error('Security listener setup failed:', error);
        }
        await this.loadExamData();
    }

    setupExamStartListener() {
        const applyPayload = (examData, source) => {
            if (this.hasAppliedRemoteExamPayload || !Array.isArray(examData?.questions) || examData.questions.length === 0) return;
            this.hasAppliedRemoteExamPayload = true;
            console.log(`Exam payload received via ${source}:`, examData.questions.length, 'questions');
            localStorage.setItem('examQuestions', JSON.stringify(examData.questions));
            localStorage.setItem('examDuration', String(examData.duration || 60));
            if (examData.startTime) localStorage.setItem('examStartTime', examData.startTime);
            window.location.reload();
        };

        if (window.electronAPI && typeof window.electronAPI.onExamStart === 'function') {
            window.electronAPI.onExamStart((examData) => applyPayload(examData, 'exam-start'));
        }
        // Socket reconnects receive exam-data before exam-start. Treat either as
        // authoritative so the instruction gate never remains on zero questions.
        if (window.electronAPI && typeof window.electronAPI.onExamData === 'function') {
            window.electronAPI.onExamData((examData) => applyPayload(examData, 'exam-data'));
        }
    }

    setupInstructionControls() {
        const agreeBox = document.getElementById('agreeInstructions');
        const beginBtn = document.getElementById('beginExamBtn');
        if (agreeBox && beginBtn) {
            const refreshStartButton = () => {
                const hasQuestions = Array.isArray(this.questions) && this.questions.length > 0;
                beginBtn.disabled = !(agreeBox.checked && hasQuestions);
            };
            agreeBox.addEventListener('change', refreshStartButton);
            beginBtn.addEventListener('click', (event) => {
                event.preventDefault();
                this.beginExam();
            });
            refreshStartButton();
        }
    }

    setupKeyboardHelpers() {
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                closeImageModal();
                closeSubmitModal();
            }
        });
    }

    setupViolationMonitoring() {
        const report = (source) => this.handleFocusViolation(source);
        document.addEventListener('visibilitychange', () => {
            if (document.hidden && this.examStartedByCandidate) report('visibilitychange');
        });
        if (window.electronAPI?.onNativeFocusLost) window.electronAPI.onNativeFocusLost(() => report('electron-blur'));
        if (window.electronAPI?.onSessionReleased) window.electronAPI.onSessionReleased(() => {
            this.examStartedByCandidate = false;
            this.openStatusModal('🔓', 'Session Released', 'The invigilator released this terminal. You may now sign in on the authorised backup terminal.', true);
        });
        if (window.electronAPI?.onSessionRejected) window.electronAPI.onSessionRejected((data) => {
            this.openStatusModal('⛔', 'Session Rejected', data?.message || 'This exam session is no longer valid.', true);
        });
    }

    async handleFocusViolation(source) {
        if (!this.examStartedByCandidate || this.isSubmitting) return;
        // A single Alt+Tab normally produces both Electron blur and visibilitychange.
        if (Date.now() - this.lastViolationAt < 1200) return;
        this.lastViolationAt = Date.now();
        this.focusViolationCount += 1;
        const count = this.focusViolationCount;
        const overlay = document.getElementById('focusViolationOverlay');
        if (overlay) overlay.classList.add('open');
        try {
            await window.electronAPI?.reportViolation?.({ type: 'FOCUS_LOSS', source, count, details: { documentHidden: document.hidden } });
        } catch (error) { console.error('Violation reporting failed:', error); }
        if (count >= 2) {
            if (overlay) overlay.classList.add('final');
            this.openStatusModal('⛔', 'Security Policy Enforced', 'A second focus loss was detected. Your saved responses are being submitted automatically.');
            await this.finalSubmit();
        }
    }

    async loadExamData() {
        try {
            console.log('Loading exam data...');
            const storedQuestions = localStorage.getItem('examQuestions');
            const storedDuration = localStorage.getItem('examDuration');
            const storedStartTime = localStorage.getItem('examStartTime');

            if (storedQuestions && storedQuestions !== 'undefined') {
                const parsedQuestions = JSON.parse(storedQuestions);
                this.questions = Array.isArray(parsedQuestions) ? parsedQuestions : [];
            }

            if (storedDuration && storedDuration !== 'undefined') {
                const parsedDur = parseInt(storedDuration, 10);
                if (!isNaN(parsedDur) && parsedDur > 0) {
                    this.examDuration = parsedDur;
                }
            }

            if (storedStartTime && storedStartTime !== 'undefined') {
                this.examStartTime = new Date(storedStartTime);
            }

            const candidateInfo = JSON.parse(localStorage.getItem('candidateInfo') || 'null');
            if (candidateInfo) {
                this.populateCandidateInfo(candidateInfo);
            }

            this.populateInstructionsView();

            if (!this.questions || this.questions.length === 0) {
                const waitBanner = document.getElementById('instWaitBanner');
                if (waitBanner) waitBanner.classList.remove('hidden');
                this.showMessage('Waiting for invigilator to start the exam...', 'info');
                return;
            }
        } catch (error) {
            console.error('Exam data loading error:', error);
            this.showMessage('Error loading exam data. Please contact the invigilator.', 'error');
        }
    }

    populateCandidateInfo(candidateInfo) {
        const setEl = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.textContent = val;
        };

        setEl('candidateName', candidateInfo.name || 'Candidate');
        setEl('armyNumber', candidateInfo.armyNumber || '—');
        setEl('candidateRank', candidateInfo.rank || '—');

        setEl('instCandidateName', candidateInfo.name || 'Candidate');
        setEl('instArmyNumber', candidateInfo.armyNumber || '—');
        setEl('instRank', candidateInfo.rank || '—');
    }

    populateInstructionsView() {
        const count = Array.isArray(this.questions) ? this.questions.length : 0;
        const totalMarks = count > 0
            ? this.questions.reduce((sum, q) => sum + (Number(q.marks) || 1), 0)
            : 0;

        const serverInfo = JSON.parse(localStorage.getItem('serverInfo') || 'null');
        const serverEl = document.getElementById('instServerStatus');
        if (serverEl) {
            serverEl.innerHTML = serverInfo && serverInfo.ip
                ? `<span class="dot-ok"></span> ${this.escapeHtml(serverInfo.ip)}:${this.escapeHtml(serverInfo.port)}`
                : `<span class="dot-wait"></span> Local Session`;
        }

        const qCountEl = document.getElementById('instQuestionsCount');
        if (qCountEl) {
            qCountEl.textContent = count > 0
                ? `${count} Questions (${totalMarks} Marks)`
                : 'Awaiting Paper';
        }

        const durEl = document.getElementById('instDuration');
        if (durEl) {
            durEl.textContent = `${this.examDuration} Minutes`;
        }

        // Dynamically build marking scheme table from actual loaded questions
        const tableBody = document.getElementById('markingSchemeBody');
        if (tableBody && count > 0) {
            const mcqQuestions = this.questions.filter(q => q.type !== 'truefalse');
            const tfQuestions = this.questions.filter(q => q.type === 'truefalse');
            const rows = [];

            if (mcqQuestions.length > 0) {
                const marksSet = [...new Set(mcqQuestions.map(q => Number(q.marks) || 1))].sort((a, b) => a - b);
                const markLabel = marksSet.length === 1 ? `+${marksSet[0]}` : `+${marksSet[0]} to +${marksSet[marksSet.length - 1]}`;
                rows.push(`
                    <tr>
                        <td>Multiple Choice (${mcqQuestions.length})</td>
                        <td class="mark-pos">${markLabel}</td>
                        <td>0</td>
                        <td>0</td>
                    </tr>
                `);
            }

            if (tfQuestions.length > 0) {
                const marksSet = [...new Set(tfQuestions.map(q => Number(q.marks) || 1))].sort((a, b) => a - b);
                const markLabel = marksSet.length === 1 ? `+${marksSet[0]}` : `+${marksSet[0]} to +${marksSet[marksSet.length - 1]}`;
                rows.push(`
                    <tr>
                        <td>True / False (${tfQuestions.length})</td>
                        <td class="mark-pos">${markLabel}</td>
                        <td class="mark-neg">-0.25</td>
                        <td>0</td>
                    </tr>
                `);
            }

            if (rows.length > 0) {
                tableBody.innerHTML = rows.join('');
            }
        }

        const beginBtn = document.getElementById('beginExamBtn');
        const agreeBox = document.getElementById('agreeInstructions');
        if (beginBtn && agreeBox) {
            beginBtn.disabled = !(agreeBox.checked && count > 0);
        }
    }

    beginExam() {
        if (this.examStartedByCandidate) return;
        if (!this.questions || this.questions.length === 0) {
            this.showMessage('Exam questions have not been loaded yet.', 'warning');
            return;
        }

        const agreeBox = document.getElementById('agreeInstructions');
        if (agreeBox && !agreeBox.checked) {
            this.showMessage('Please confirm you have read the instructions first.', 'warning');
            return;
        }

        this.examStartedByCandidate = true;

        const gate = document.getElementById('instructionsGate');
        const workspace = document.getElementById('examWorkspace');
        if (gate) gate.classList.add('hidden');
        if (workspace) workspace.classList.remove('hidden');

        this.renderQuestionNavigation();
        this.showQuestion(0);
        this.updateProgress();
        this.startExam();
        this.startAutoSave();
    }

    showMessage(message, type = 'info') {
        const colors = {
            info: '#1B263B',
            success: '#16A34A',
            error: '#DC2626',
            warning: '#D97706'
        };

        const messageDiv = document.createElement('div');
        messageDiv.style.cssText = `
            position: fixed;
            top: 76px;
            right: 24px;
            background: ${colors[type] || colors.info};
            color: white;
            padding: 12px 18px;
            border-radius: 8px;
            font-size: 0.86rem;
            font-weight: 600;
            z-index: 2000;
            box-shadow: 0 8px 24px rgba(15, 23, 42, 0.22);
        `;
        messageDiv.textContent = message;

        document.body.appendChild(messageDiv);

        setTimeout(() => {
            messageDiv.remove();
        }, 4000);
    }

    startExam() {
        const examDuration = Number(this.examDuration) || 60;
        const configuredSeconds = examDuration * 60;
        const serverStartedAt = this.examStartTime instanceof Date && !Number.isNaN(this.examStartTime.getTime())
            ? this.examStartTime.getTime()
            : Date.now();
        // Start from the server's recorded exam time, not a hard-coded/full
        // local duration, so late joins and reloads show the live countdown.
        const elapsedSeconds = Math.max(0, Math.floor((Date.now() - serverStartedAt) / 1000));
        const remainingTime = Math.max(0, configuredSeconds - elapsedSeconds);

        const candidateStartTime = new Date();
        localStorage.setItem('candidateStartTime', candidateStartTime.toISOString());

        console.log(`Candidate starting exam at: ${candidateStartTime}`);
        console.log(`Server duration: ${examDuration} minutes; ${remainingTime} seconds remaining`);

        this.examTimer = new ExamTimer(
            remainingTime,
            (time) => this.updateTimerDisplay(time),
            () => this.autoSubmitExam(),
            true
        );

        this.examTimer.start();

        try {
            if (this.securityManager && typeof this.securityManager.startExamMonitoring === 'function') {
                this.securityManager.startExamMonitoring();
            }
        } catch (error) {
            console.error('Error starting security monitoring:', error);
        }
    }

    updateTimerDisplay(time) {
        const timerElement = document.getElementById('examTimer');
        const timerContainer = document.getElementById('timerContainer');
        const statusElement = document.getElementById('timerStatus');

        if (!timerElement) return;

        timerElement.textContent = `${time.minutes.toString().padStart(2, '0')}:${time.seconds.toString().padStart(2, '0')}`;

        // Toggle warning (Amber under 5 min) and critical (Pulsing Red under 1 min)
        if (timerContainer) {
            timerContainer.classList.toggle('state-warning', !!time.isWarning);
            timerContainer.classList.toggle('state-critical', !!time.isCritical);
        }

        timerElement.classList.toggle('blinking', !!time.isBlinking);
        timerElement.classList.toggle('critical', !!time.isCritical);

        if (statusElement) {
            if (time.totalSeconds <= 60) {
                statusElement.textContent = 'Critical (< 1 min)';
                statusElement.style.color = '#FCA5A5';
            } else if (time.totalSeconds <= 300) {
                statusElement.textContent = 'Warning (< 5 min)';
                statusElement.style.color = '#FCD34D';
            } else {
                statusElement.textContent = 'In Progress';
                statusElement.style.color = '#E2E8F0';
            }
        }
    }

    showQuestion(index) {
        if (!this.questions || index < 0 || index >= this.questions.length) return;

        this.currentQuestionIndex = index;
        this.visitedQuestions.add(index);
        const question = this.questions[index];

        // Update question number label
        const questionNumberEl = document.getElementById('questionNumber');
        if (questionNumberEl) {
            questionNumberEl.textContent = `Question ${index + 1} of ${this.questions.length}`;
        }

        // Update Section / Category & Type tag
        const sectionTagEl = document.getElementById('questionSectionTag');
        if (sectionTagEl) {
            const cat = question.category ? this.formatCategory(question.category) : 'General';
            const typeLabel = question.type === 'truefalse' ? 'True / False' : 'Multiple Choice';
            sectionTagEl.textContent = `${cat} · ${typeLabel}`;
        }

        // Update Marks indicator
        const marksTagEl = document.getElementById('questionMarksTag');
        if (marksTagEl) {
            const posMarks = Number(question.marks) || 1;
            const negText = question.type === 'truefalse' ? '-0.25 Neg.' : '0 Neg.';
            marksTagEl.textContent = `+${posMarks} ${posMarks === 1 ? 'Mark' : 'Marks'} · ${negText}`;
        }

        // Update question text & optional images (supports imageUrl + legacy images[])
        const questionTextEl = document.getElementById('questionText');
        let questionHtml = `<span class="q-inline-num">Q${index + 1}.</span> ${this.escapeHtml(question.text)}`;

        const imageSources = [];
        // Accept current JSON fields, SQLite-style image_url, and legacy images.
        const primaryImage = question.imageUrl || question.image_url;
        if (primaryImage) {
            const resolved = this.resolveImageUrl(primaryImage);
            if (resolved) imageSources.push(resolved);
        }
        if (Array.isArray(question.images)) {
            question.images.forEach(src => {
                const resolved = this.resolveImageUrl(src);
                if (resolved && !imageSources.includes(resolved)) {
                    imageSources.push(resolved);
                }
            });
        }

        imageSources.forEach(src => {
            questionHtml += `
                <div class="question-image-wrapper" style="display:block;">
                    <img src="${this.escapeHtml(src)}" class="question-image" style="display:block;" alt="Question figure" onclick="openImageModal(this.src)" />
                    <div>
                        <button type="button" class="zoom-hint" onclick="openImageModal('${this.escapeHtml(src)}')">🔍 Click / Tap to Zoom</button>
                    </div>
                    <div class="image-diagnostic-banner" hidden></div>
                </div>`;
        });
        questionTextEl.innerHTML = questionHtml;
        questionTextEl.querySelectorAll('.question-image').forEach(image => {
            const wrapper = image.closest('.question-image-wrapper');
            if (wrapper) {
                wrapper.hidden = false;
                wrapper.style.display = 'block';
                wrapper.classList.remove('image-load-failed');
            }
            image.hidden = false;
            image.style.display = 'block';
            console.info('[Exam image] rendering:', image.src);
            this.attachImageDiagnostics(image);
        });

        // Render tactile radio-style option cards
        const optionsContainer = document.getElementById('optionsContainer');
        optionsContainer.innerHTML = '';

        const currentSaved = this.answers.get(index);
        question.options.forEach(option => {
            const optionElement = document.createElement('div');
            optionElement.className = 'option';
            optionElement.setAttribute('role', 'radio');
            const isSelected = currentSaved === option.letter;
            optionElement.setAttribute('aria-checked', isSelected ? 'true' : 'false');
            if (isSelected) {
                optionElement.classList.add('selected');
            }

            let optionContent = `
                <span class="option-radio" aria-hidden="true"></span>
                <span class="option-letter">${this.escapeHtml(option.letter)}</span>
            `;

            if (option.image) {
                const resolvedOptionImg = this.resolveImageUrl(option.image);
                optionContent += `<span class="option-text"><img src="${this.escapeHtml(resolvedOptionImg)}" class="option-image" alt="Option ${this.escapeHtml(option.letter)}" /></span>`;
            } else {
                optionContent += `<span class="option-text">${this.escapeHtml(option.text)}</span>`;
            }

            optionElement.innerHTML = optionContent;
            optionElement.addEventListener('click', (event) => this.selectAnswer(option.letter, event));
            optionsContainer.appendChild(optionElement);
        });

        // Update footer button states
        const prevBtn = document.getElementById('prevBtn');
        if (prevBtn) prevBtn.disabled = index === 0;

        const saveNextBtn = document.getElementById('saveNextBtn');
        if (saveNextBtn) {
            saveNextBtn.textContent = index === this.questions.length - 1
                ? 'Save Response ✓'
                : 'Save & Next →';
        }

        this.updateNavigation();
        this.updateProgress();
    }

    formatCategory(cat) {
        if (!cat) return 'General';
        return String(cat)
            .replace(/[_-]+/g, ' ')
            .replace(/\b\w/g, c => c.toUpperCase());
    }

    selectAnswer(answer, event) {
        try {
            if (!this.answers) {
                this.answers = new Map();
            }

            this.answers.set(this.currentQuestionIndex, answer);
            this.visitedQuestions.add(this.currentQuestionIndex);

            this.updateNavigation();
            this.updateProgress();

            const options = document.querySelectorAll('#optionsContainer .option');
            options.forEach(opt => {
                opt.classList.remove('selected');
                opt.setAttribute('aria-checked', 'false');
            });

            if (event && event.currentTarget) {
                event.currentTarget.classList.add('selected');
                event.currentTarget.setAttribute('aria-checked', 'true');
            }
        } catch (error) {
            console.error('Error in selectAnswer:', error);
        }
    }

    clearResponse() {
        if (this.answers.has(this.currentQuestionIndex)) {
            this.answers.delete(this.currentQuestionIndex);
        }

        const options = document.querySelectorAll('#optionsContainer .option');
        options.forEach(opt => {
            opt.classList.remove('selected');
            opt.setAttribute('aria-checked', 'false');
        });

        this.updateNavigation();
        this.updateProgress();
    }

    saveAndNext() {
        if (this.questions && this.currentQuestionIndex < this.questions.length - 1) {
            this.showQuestion(this.currentQuestionIndex + 1);
        } else {
            this.updateNavigation();
            this.updateProgress();
            this.showAutoSaveIndicator('✓ Response saved (Last question)');
        }
    }

    markForReview() {
        if (this.markedQuestions.has(this.currentQuestionIndex)) {
            this.markedQuestions.delete(this.currentQuestionIndex);
        } else {
            this.markedQuestions.add(this.currentQuestionIndex);
        }
        this.updateNavigation();
    }

    markForReviewAndNext() {
        this.markedQuestions.add(this.currentQuestionIndex);
        if (this.questions && this.currentQuestionIndex < this.questions.length - 1) {
            this.showQuestion(this.currentQuestionIndex + 1);
        } else {
            this.updateNavigation();
        }
    }

    nextQuestion() {
        if (this.questions && this.currentQuestionIndex < this.questions.length - 1) {
            this.showQuestion(this.currentQuestionIndex + 1);
        }
    }

    previousQuestion() {
        if (this.currentQuestionIndex > 0) {
            this.showQuestion(this.currentQuestionIndex - 1);
        }
    }

    renderQuestionNavigation() {
        const grid = document.getElementById('questionsGrid');
        if (!grid) return;
        grid.innerHTML = '';

        this.questions.forEach((_, index) => {
            const numberElement = document.createElement('button');
            numberElement.type = 'button';
            numberElement.className = 'question-number not-visited';
            numberElement.textContent = index + 1;
            numberElement.setAttribute('aria-label', `Go to question ${index + 1}`);
            numberElement.addEventListener('click', () => {
                this.showQuestion(index);
                if (window.innerWidth <= 960) {
                    togglePaletteDrawer(false);
                }
            });

            grid.appendChild(numberElement);
        });
    }

    updateNavigation() {
        const numbers = document.querySelectorAll('.question-number');
        let countAnswered = 0;
        let countNotAnswered = 0;
        let countMarked = 0;
        let countNotVisited = 0;

        numbers.forEach((number, index) => {
            number.classList.remove('active', 'answered', 'not-answered', 'marked', 'not-visited');

            const isAnswered = this.answers.has(index);
            const isMarked = this.markedQuestions.has(index);
            const isVisited = this.visitedQuestions.has(index);

            if (isMarked) {
                number.classList.add('marked');
                if (isAnswered) {
                    number.classList.add('answered');
                }
                countMarked++;
            } else if (isAnswered) {
                number.classList.add('answered');
                countAnswered++;
            } else if (isVisited) {
                number.classList.add('not-answered');
                countNotAnswered++;
            } else {
                number.classList.add('not-visited');
                countNotVisited++;
            }

            if (index === this.currentQuestionIndex) {
                number.classList.add('active');
            }
        });

        const setCount = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.textContent = val;
        };

        setCount('countAnswered', countAnswered);
        setCount('countNotAnswered', countNotAnswered);
        setCount('countMarked', countMarked);
        setCount('countNotVisited', countNotVisited);
    }

    updateProgress() {
        try {
            const answered = this.answers ? this.answers.size : 0;
            const total = this.questions ? this.questions.length : 0;
            const percentage = total > 0 ? (answered / total) * 100 : 0;

            const progressFill = document.getElementById('progressFill');
            const progressText = document.getElementById('progressText');

            if (progressFill) {
                progressFill.style.width = `${percentage}%`;
            }

            if (progressText) {
                progressText.textContent = `${answered} / ${total} answered`;
            }
        } catch (error) {
            console.error('Error updating progress:', error);
        }
    }

    startAutoSave() {
        this.autoSaveInterval = setInterval(() => {
            this.autoSaveAnswers();
        }, 60000);

        this.securityStatusInterval = setInterval(() => {
            this.updateSecurityStatus();
        }, 10000);

        setTimeout(() => this.updateSecurityStatus(), 1000);
    }

    async autoSaveAnswers() {
        try {
            if (window.electronAPI && typeof window.electronAPI.autoSaveAnswers === 'function') {
                await window.electronAPI.autoSaveAnswers({
                    answers: Array.from(this.answers.entries()),
                    timestamp: new Date().toISOString()
                });
            }
            this.showAutoSaveIndicator();
        } catch (error) {
            console.error('Auto-save failed:', error);
        }
    }

    showAutoSaveIndicator(customText) {
        const indicator = document.getElementById('autoSaveIndicator');
        if (!indicator) return;
        indicator.textContent = customText || '✓ Progress auto-saved';
        indicator.classList.add('show');
        setTimeout(() => indicator.classList.remove('show'), 2200);
    }

    updateSecurityStatus() {
        try {
            const statusElement = document.getElementById('securityStatus');
            if (statusElement && this.securityManager) {
                const report = this.securityManager.getSecurityReport();
                statusElement.textContent = `${report.isMonitoring ? 'Active' : 'Standby'} · Warnings: ${report.totalWarnings || 0}`;
            }
        } catch (error) {
            console.error('Error updating security status:', error);
        }
    }

    submitExam() {
        if (this.isSubmitting) return;

        const total = this.questions ? this.questions.length : 0;
        const answered = this.answers ? this.answers.size : 0;
        const unattempted = Math.max(0, total - answered);
        const marked = this.markedQuestions ? this.markedQuestions.size : 0;

        const setModalVal = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.textContent = val;
        };

        setModalVal('modalTotalQ', total);
        setModalVal('modalAnsweredQ', answered);
        setModalVal('modalUnattemptedQ', unattempted);
        setModalVal('modalMarkedQ', marked);

        const emptyWarn = document.getElementById('modalEmptyWarning');
        if (emptyWarn) {
            emptyWarn.classList.toggle('hidden', answered > 0);
        }

        const modal = document.getElementById('submitConfirmModal');
        if (modal) modal.classList.add('open');
    }

    async confirmFinalSubmit() {
        closeSubmitModal();
        this.openStatusModal('⏳', 'Submitting Examination', 'Encrypting and uploading your responses to the exam server...');
        await this.finalSubmit();
    }

    async autoSubmitExam() {
        if (this.isSubmitting) return;
        closeSubmitModal();
        this.openStatusModal('⏰', 'Time Expired — Auto-Submitting', 'Your exam duration has ended. Submitting your saved responses automatically...');
        await this.finalSubmit();
    }

    openStatusModal(icon, title, message, showClose = false) {
        const modal = document.getElementById('submissionStatusModal');
        const iconEl = document.getElementById('subStatusIcon');
        const titleEl = document.getElementById('subStatusTitle');
        const msgEl = document.getElementById('subStatusMessage');
        const actionsEl = document.getElementById('subStatusActions');

        if (iconEl) iconEl.textContent = icon;
        if (titleEl) titleEl.textContent = title;
        if (msgEl) msgEl.textContent = message;
        if (actionsEl) actionsEl.classList.toggle('hidden', !showClose);
        if (modal) modal.classList.add('open');
    }

    async finalSubmit() {
        if (this.isSubmitting) return;
        this.isSubmitting = true;
        console.log('=== STARTING FINAL SUBMIT ===');

        try {
            const serverInfo = JSON.parse(localStorage.getItem('serverInfo') || 'null');
            const candidateInfo = JSON.parse(localStorage.getItem('candidateInfo') || 'null');

            if (!serverInfo) {
                this.isSubmitting = false;
                this.openStatusModal('❌', 'Submission Failed', 'Server information not found. Please contact the invigilator.', true);
                return;
            }

            if (!candidateInfo) {
                this.isSubmitting = false;
                this.openStatusModal('❌', 'Submission Failed', 'Candidate information not found. Please contact the invigilator.', true);
                return;
            }

            let formattedAnswers = [];
            if (this.answers && typeof this.answers.entries === 'function') {
                formattedAnswers = Array.from(this.answers.entries()).map(([index, answer]) => [this.questions[index]?.id, answer]).filter(([id]) => !!id);
            } else if (this.answers && typeof this.answers === 'object') {
                formattedAnswers = Object.entries(this.answers);
            }

            let securityReport = {
                warnings: [],
                startTime: new Date().toISOString(),
                endTime: new Date().toISOString()
            };

            try {
                if (this.securityManager && typeof this.securityManager.getSecurityReport === 'function') {
                    securityReport = this.securityManager.getSecurityReport();
                }
            } catch (error) {
                console.error('Error getting security report:', error);
            }

            const candidateStartTime = localStorage.getItem('candidateStartTime');
            const startTime = candidateStartTime ? new Date(candidateStartTime) : new Date();
            const endTime = new Date();
            const timeTaken = Math.floor((endTime - startTime) / 1000);

            const submissionData = {
                armyNumber: candidateInfo.armyNumber,
                candidateId: candidateInfo.armyNumber,
                candidate: candidateInfo,
                answers: formattedAnswers,
                submittedAt: endTime.toISOString(),
                startedAt: startTime.toISOString(),
                timeTaken: `${Math.floor(timeTaken / 60)} minutes ${timeTaken % 60} seconds`,
                securityReport: securityReport
            };

            console.log('Submitting exam data:', submissionData);

            if (!submissionData.armyNumber) {
                this.isSubmitting = false;
                this.openStatusModal('❌', 'Submission Failed', 'Missing army number for submission.', true);
                return;
            }

            if (!Array.isArray(submissionData.answers)) {
                this.isSubmitting = false;
                this.openStatusModal('❌', 'Submission Failed', 'Invalid answers format.', true);
                return;
            }

            const result = await window.electronAPI.submitExam({
                examData: submissionData,
                serverInfo: serverInfo
            });

            if (result.success) {
                console.log('✅ Exam submitted successfully!');

                if (result.result) {
                    localStorage.setItem('examResult', JSON.stringify(result.result));
                }

                localStorage.removeItem('examQuestions');
                localStorage.removeItem('examDuration');
                localStorage.removeItem('examStartTime');
                localStorage.removeItem('candidateStartTime');

                this.openStatusModal('✅', 'Examination Submitted', 'Responses recorded successfully. Loading your official result...');

                setTimeout(() => {
                    window.location.href = 'result-page.html';
                }, 900);
            } else {
                this.isSubmitting = false;
                console.error('❌ Submission failed:', result.error);
                this.openStatusModal('❌', 'Submission Failed', result.error || 'Server rejected submission. Please retry or contact the invigilator.', true);
            }
        } catch (error) {
            this.isSubmitting = false;
            console.error('Submission error:', error);
            this.openStatusModal('❌', 'Submission Error', error.message || 'Network error occurred while submitting.', true);
        }
    }

    destroy() {
        try {
            if (this.examTimer) this.examTimer.destroy();
        } catch (error) {
            console.error('Error destroying exam timer:', error);
        }

        try {
            if (this.autoSaveInterval) clearInterval(this.autoSaveInterval);
        } catch (error) {
            console.error('Error clearing auto-save interval:', error);
        }

        try {
            if (this.securityStatusInterval) clearInterval(this.securityStatusInterval);
        } catch (error) {
            console.error('Error clearing security status interval:', error);
        }

        try {
            if (this.securityManager && typeof this.securityManager.stopExamMonitoring === 'function') {
                this.securityManager.stopExamMonitoring();
            }
        } catch (error) {
            console.error('Error stopping security monitoring:', error);
        }
    }

    resolveImageUrl(src) {
        if (!src || typeof src !== 'string') return '';
        const raw = src.trim();
        if (/^(data:|blob:)/i.test(raw)) return raw;

        let uploadPath = raw;
        if (/^https?:\/\//i.test(raw)) {
            try {
                const parsed = new URL(raw);
                if (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
                    return raw;
                }
                uploadPath = parsed.pathname + parsed.search;
            } catch (e) {
                return raw;
            }
        }

        // Upload paths may be stored as /uploads/..., uploads/... or with
        // Windows separators. Always use the Invigilator LAN origin rather
        // than resolving against the candidate's file:// page.
        const normalizedPath = uploadPath.replace(/\\/g, '/').replace(/^\.\//, '');
        const cleanPath = normalizedPath.startsWith('/') ? normalizedPath : `/${normalizedPath}`;
        try {
            const serverInfo = JSON.parse(localStorage.getItem('serverInfo') || '{}');
            const host = serverInfo.ip || serverInfo.host || 'localhost';
            const port = serverInfo.port || 9611;
            return new URL(cleanPath, `http://${host}:${port}`).toString();
        } catch (error) {
            console.error('Could not resolve question image URL:', error);
            return `http://localhost:9611${cleanPath}`;
        }
    }

    attachImageDiagnostics(image) {
        const wrapper = image.closest('.question-image-wrapper');
        const banner = wrapper ? wrapper.querySelector('.image-diagnostic-banner') : null;
        const setStatus = (status, failed = false) => {
            if (!wrapper) return;
            wrapper.dataset.imageStatus = status;
            wrapper.classList.toggle('image-load-failed', failed);
            if (banner) {
                banner.hidden = !failed;
                banner.style.display = failed ? 'block' : 'none';
                banner.textContent = failed ? status : '';
            }
        };

        const handleError = async () => {
            const url = image.currentSrc || image.src;
            setStatus(`Image load failed — checking server (${url})…`, true);
            console.error('[Exam image] failed to load:', url);
            try {
                const response = await fetch(url, { method: 'HEAD', cache: 'no-store' });
                setStatus(`Image load failed (HTTP ${response.status}) — URL: ${url}`, true);
                console.error('[Exam image] diagnostic HTTP status:', response.status, url);
            } catch (error) {
                setStatus(`Image load failed (${error.message || 'network/CSP blocked'}) — URL: ${url}`, true);
                console.error('[Exam image] diagnostic request failed:', error, url);
            }
        };

        const handleLoad = () => {
            setStatus('Image loaded', false);
            console.info('[Exam image] loaded:', image.currentSrc || image.src);
        };

        if (image.complete) {
            if (image.naturalWidth > 0) {
                handleLoad();
            } else {
                handleError();
            }
            return;
        }

        image.addEventListener('load', handleLoad, { once: true });
        image.addEventListener('error', handleError, { once: true });
    }

    escapeHtml(text) {
        if (text === null || text === undefined) return '';
        return String(text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }
}

// Global controller & UI helper functions
let examController;

function beginExamFromInstructions() {
    examController?.beginExam();
}

function markForReview() {
    examController?.markForReview();
}

function markForReviewAndNext() {
    examController?.markForReviewAndNext();
}

function saveAndNext() {
    examController?.saveAndNext();
}

function clearResponse() {
    examController?.clearResponse();
}

function previousQuestion() {
    examController?.previousQuestion();
}

function nextQuestion() {
    examController?.nextQuestion();
}

function submitExam() {
    examController?.submitExam();
}

function confirmFinalSubmit() {
    examController?.confirmFinalSubmit();
}

function closeSubmitModal() {
    const modal = document.getElementById('submitConfirmModal');
    if (modal) modal.classList.remove('open');
}

function closeStatusModal() {
    const modal = document.getElementById('submissionStatusModal');
    if (modal) modal.classList.remove('open');
}

let currentImageZoom = 1;
let zoomedImageBaseWidth = 0;

function applyImageZoom() {
    const img = document.getElementById('zoomedImage');
    const label = document.getElementById('zoomLevelLabel');
    if (label) {
        label.textContent = `${Math.round(currentImageZoom * 100)}%`;
    }
    if (!img) return;

    if (currentImageZoom === 1) {
        img.style.width = '';
        img.style.maxWidth = '100%';
        img.style.maxHeight = '100%';
        img.style.cursor = 'zoom-in';
    } else {
        const baseW = zoomedImageBaseWidth || img.naturalWidth || img.clientWidth || 600;
        img.style.maxWidth = 'none';
        img.style.maxHeight = 'none';
        img.style.width = `${Math.round(baseW * currentImageZoom)}px`;
        img.style.cursor = currentImageZoom > 1 ? 'zoom-out' : 'zoom-in';
    }
}

function adjustImageZoom(delta) {
    currentImageZoom = Math.min(3, Math.max(0.5, Number((currentImageZoom + delta).toFixed(2))));
    applyImageZoom();
}

function resetImageZoom() {
    currentImageZoom = 1;
    applyImageZoom();
}

function toggleDoubleTapZoom() {
    currentImageZoom = currentImageZoom > 1 ? 1 : 2;
    applyImageZoom();
}

function openImageModal(src) {
    const modal = document.getElementById('imageZoomModal');
    const img = document.getElementById('zoomedImage');
    if (modal && img && src) {
        currentImageZoom = 1;
        zoomedImageBaseWidth = 0;
        img.onload = () => {
            zoomedImageBaseWidth = img.clientWidth || img.naturalWidth || 600;
            applyImageZoom();
        };
        img.src = src;
        modal.classList.add('open');
        applyImageZoom();
    }
}

function closeImageModal() {
    const modal = document.getElementById('imageZoomModal');
    if (modal) modal.classList.remove('open');
    currentImageZoom = 1;
}

document.addEventListener('DOMContentLoaded', () => {
    const zoomBody = document.getElementById('zoomBody');
    if (zoomBody) {
        zoomBody.addEventListener('wheel', (e) => {
            if (e.ctrlKey || e.metaKey || document.getElementById('imageZoomModal')?.classList.contains('open')) {
                e.preventDefault();
                adjustImageZoom(e.deltaY < 0 ? 0.2 : -0.2);
            }
        }, { passive: false });
    }
});

function setFontSize(size) {
    const display = document.getElementById('questionDisplay');
    if (!display) return;
    display.classList.remove('font-sm', 'font-md', 'font-lg');
    display.classList.add(`font-${size}`);

    document.querySelectorAll('.font-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.size === size);
    });
}

function togglePaletteDrawer(forceState) {
    const drawer = document.getElementById('questionNavDrawer');
    const backdrop = document.getElementById('drawerBackdrop');
    if (!drawer) return;

    const willOpen = typeof forceState === 'boolean' ? forceState : !drawer.classList.contains('open');
    drawer.classList.toggle('open', willOpen);
    if (backdrop) backdrop.classList.toggle('open', willOpen);
}

// Initialize exam when page loads
document.addEventListener('DOMContentLoaded', () => {
    try {
        console.log('Initializing ExamController...');
        examController = new ExamController();
        console.log('ExamController initialized successfully');
    } catch (error) {
        console.error('Error initializing ExamController:', error);
    }
});

// Cleanup on page unload
window.addEventListener('beforeunload', () => {
    if (examController) {
        examController.destroy();
    }
});

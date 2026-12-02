/**
 * AMMOS YACHT CREW by BlueEye Luxury LLC — Interactive UI Script
 * - Mobile hamburger navigation drawer open/close toggle
 * - Interactive "For Captains" vs "For Crew" role tab switcher & highlighter
 * - FAQ accordion expand/collapse handler (for support.html)
 * - Live API form submission handler (for support.html & delete-account.html)
 */

document.addEventListener('DOMContentLoaded', () => {
  /* ========================================================================
     1. Mobile Hamburger Menu Open/Close Toggle
     ======================================================================== */
  const navToggle = document.querySelector('.nav-toggle');
  const navMenu = document.querySelector('.nav-menu');

  if (navToggle && navMenu) {
    const closeMobileMenu = () => {
      navMenu.classList.remove('is-open');
      navToggle.setAttribute('aria-expanded', 'false');
    };

    navToggle.addEventListener('click', (event) => {
      event.stopPropagation();
      const isOpen = navMenu.classList.toggle('is-open');
      navToggle.setAttribute('aria-expanded', String(isOpen));
    });

    // Close drawer when clicking a navigation link
    const navLinks = navMenu.querySelectorAll('a');
    navLinks.forEach((link) => {
      link.addEventListener('click', () => {
        closeMobileMenu();
      });
    });

    // Close drawer when clicking outside the header
    document.addEventListener('click', (event) => {
      if (
        navMenu.classList.contains('is-open') &&
        !navMenu.contains(event.target) &&
        !navToggle.contains(event.target)
      ) {
        closeMobileMenu();
      }
    });

    // Close drawer on Escape key
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && navMenu.classList.contains('is-open')) {
        closeMobileMenu();
        navToggle.focus();
      }
    });
  }

  /* ========================================================================
     2. Interactive Tab Switcher: "For Captains" vs "For Crew"
     ======================================================================== */
  const roleTabButtons = document.querySelectorAll('[data-role-tab]');
  const rolePanels = document.querySelectorAll('[data-role-panel]');

  if (roleTabButtons.length > 0 && rolePanels.length > 0) {
    const activateRoleTab = (selectedRole) => {
      roleTabButtons.forEach((btn) => {
        const isTarget = btn.getAttribute('data-role-tab') === selectedRole;
        btn.classList.toggle('active', isTarget);
        btn.setAttribute('aria-selected', String(isTarget));
      });

      rolePanels.forEach((panel) => {
        const panelRole = panel.getAttribute('data-role-panel');
        if (selectedRole === 'all') {
          panel.classList.add('is-highlighted');
          panel.classList.remove('is-dimmed');
        } else if (panelRole === selectedRole) {
          panel.classList.add('is-highlighted');
          panel.classList.remove('is-dimmed');
        } else {
          panel.classList.remove('is-highlighted');
          panel.classList.add('is-dimmed');
        }
      });
    };

    roleTabButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetRole = btn.getAttribute('data-role-tab');
        if (targetRole) {
          activateRoleTab(targetRole);
        }
      });
    });

    // Allow clicking directly on a role card to highlight its tab
    rolePanels.forEach((panel) => {
      panel.addEventListener('click', () => {
        const panelRole = panel.getAttribute('data-role-panel');
        if (panelRole) {
          activateRoleTab(panelRole);
        }
      });
    });
  }

  /* ========================================================================
     3. FAQ Accordion Expand/Collapse Handler (for support.html)
     ======================================================================== */
  const faqQuestions = document.querySelectorAll('.faq-question');

  if (faqQuestions.length > 0) {
    faqQuestions.forEach((questionBtn) => {
      questionBtn.addEventListener('click', () => {
        const parentItem = questionBtn.closest('.faq-item');
        if (!parentItem) return;

        const isOpen = parentItem.classList.toggle('is-open');
        questionBtn.setAttribute('aria-expanded', String(isOpen));
      });
    });
  }

  /* ========================================================================
     4. Live API Form Submit Handler (for support.html & delete-account.html)
     ======================================================================== */
  const AMMOS_API_ENDPOINT = "/api/contact";
  const managedForms = document.querySelectorAll('#support-form, #delete-account-form');

  managedForms.forEach((form) => {
    const submitBtn = form.querySelector('button[type="submit"]');
    const defaultBtnText = submitBtn ? submitBtn.textContent.trim() : 'Submit';

    const ensureConfirmationEl = () => {
      let confirmationEl = form.querySelector('.form-confirmation');
      if (!confirmationEl && form.parentElement) {
        confirmationEl = form.parentElement.querySelector('.form-confirmation');
      }
      if (!confirmationEl) {
        confirmationEl = document.createElement('div');
        confirmationEl.className = 'form-confirmation';
        confirmationEl.setAttribute('role', 'status');
        confirmationEl.setAttribute('aria-live', 'polite');
        form.appendChild(confirmationEl);
      }
      return confirmationEl;
    };

    const showSuccessBanner = (el, refId, isDeleteForm) => {
      el.style.backgroundColor = 'var(--color-surface-mint)';
      el.style.borderColor = 'var(--color-primary)';
      el.style.color = 'var(--color-text-main)';
      el.textContent = '';

      const titleStrong = document.createElement('strong');
      titleStrong.style.color = 'var(--color-primary)';
      titleStrong.textContent = `Request Received — Reference ID #${refId}`;

      const bodyText = document.createElement('p');
      bodyText.style.marginTop = '0.35rem';
      bodyText.style.marginBottom = '0';
      bodyText.style.fontSize = '0.92rem';
      bodyText.style.color = 'var(--color-text-main)';
      bodyText.textContent = isDeleteForm
        ? 'Your AMMOS YACHT CREW account & data deletion request has been logged by BlueEye Luxury LLC. A confirmation email copy with your ticket Reference ID has been sent to your email address, and our team will process your request within 7 business days.'
        : 'Thank you for contacting AMMOS YACHT CREW Support at BlueEye Luxury LLC. A confirmation email copy with your ticket Reference ID has been sent to your inbox, and our team will reply within 24 hours.';

      el.appendChild(titleStrong);
      el.appendChild(bodyText);
      el.classList.add('is-visible');
    };

    const showErrorBanner = (el, errorMessage, includeMailtoFallback = true) => {
      el.style.backgroundColor = 'var(--color-bg-gray)';
      el.style.borderColor = 'var(--color-text-main)';
      el.style.color = 'var(--color-text-main)';
      el.textContent = '';

      const msgSpan = document.createElement('span');
      msgSpan.textContent = errorMessage + (includeMailtoFallback ? ' You can also reach us directly at ' : '');
      el.appendChild(msgSpan);

      if (includeMailtoFallback) {
        const mailLink = document.createElement('a');
        mailLink.href = 'mailto:support@ammosapp.com';
        mailLink.textContent = 'support@ammosapp.com';
        mailLink.style.fontWeight = '700';
        mailLink.style.textDecoration = 'underline';
        el.appendChild(mailLink);
        el.appendChild(document.createTextNode('.'));
      }

      el.classList.add('is-visible');
    };

    form.addEventListener('submit', async (event) => {
      event.preventDefault();

      const confirmationEl = ensureConfirmationEl();
      const formData = new FormData(form);
      const turnstileToken = String(formData.get('cf-turnstile-response') || '').trim();

      if (!turnstileToken) {
        showErrorBanner(
          confirmationEl,
          'Please complete the Cloudflare security check above before submitting.',
          false
        );
        return;
      }

      const isDeleteForm =
        form.id === 'delete-account-form' ||
        form.classList.contains('delete-account-form');

      const payload = {
        formType: isDeleteForm ? 'deletion' : 'support',
        turnstileToken,
        name: String(formData.get('full_name') || formData.get('name') || '').trim(),
        email: String(formData.get('email') || '').trim(),
        role: String(formData.get('role') || '').trim(),
        topic: String(formData.get('topic') || '').trim(),
        message: String(formData.get('message') || '').trim(),
        deletion_type: String(formData.get('deletion_type') || '').trim(),
        notes: String(formData.get('notes') || formData.get('note') || '').trim(),
      };

      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Sending...';
      }

      try {
        const response = await fetch(AMMOS_API_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        });

        const data = await response.json().catch(() => ({}));

        if (response.ok && data && data.ok) {
          form.reset();
          if (window.turnstile) {
            window.turnstile.reset();
          }
          showSuccessBanner(confirmationEl, data.refId || 'AM-000000', isDeleteForm);
        } else {
          if (window.turnstile) {
            window.turnstile.reset();
          }
          const serverError =
            (data && data.error) ||
            'We could not submit your request right now.';
          showErrorBanner(confirmationEl, serverError, true);
        }
      } catch {
        if (window.turnstile) {
          window.turnstile.reset();
        }
        showErrorBanner(
          confirmationEl,
          'A network error occurred while sending your request.',
          true
        );
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = defaultBtnText;
        }
      }
    });
  });
});


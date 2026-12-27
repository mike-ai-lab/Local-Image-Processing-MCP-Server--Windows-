(defun make-rect (x1 y1 x2 y2 layer / )
  (entmake
    (list
      '(0 . "LWPOLYLINE")
      '(100 . "AcDbEntity")
      (cons 8 layer)
      '(100 . "AcDbPolyline")
      '(90 . 4)
      '(70 . 1)
      '(43 . 0.0)
      (cons 10 (list x1 y1))
      (cons 10 (list x2 y1))
      (cons 10 (list x2 y2))
      (cons 10 (list x1 y2))
    )
  )
)

(defun make-text (x y h str layer / )
  (entmake
    (list
      '(0 . "TEXT")
      '(100 . "AcDbEntity")
      (cons 8 layer)
      '(100 . "AcDbText")
      (cons 10 (list x y 0.0))
      (cons 40 h)
      (cons 1 str)
      '(50 . 0.0)
      '(72 . 1)
      (cons 11 (list x y 0.0))
    )
  )
)

(defun c:run-tasks (/ ss i ed txt ins h tw x1 y1 x2 y2
                      ss2 j ent2 ed2 pts len01 len12
                      p0 p1 p2 p3 cx cy
                      tol target-w target-h
                      t1cnt t2cnt)

  (setq tol      2.0
        target-w 250.7214
        target-h 390.6014
        t1cnt    0
        t2cnt    0)

  ;; TASK 1: Frame all CKT# texts
  (setq ss (ssget "X" '((0 . "TEXT,MTEXT") (8 . "CKT-LABELS"))))
  (if ss
    (progn
      (setq i 0)
      (repeat (sslength ss)
        (setq ed  (entget (ssname ss i)))
        (setq txt (cdr (assoc 1 ed)))
        (if (and txt (wcmatch (strcase txt) "CKT`#*"))
          (progn
            (setq ins (cdr (assoc 10 ed)))
            (setq h   (cdr (assoc 40 ed)))
            (setq tw  (* h 0.65 (strlen txt)))
            (setq x1  (- (car ins)  (* h 0.3)))
            (setq y1  (- (cadr ins) (* h 0.2)))
            (setq x2  (+ (car ins)  tw (* h 0.3)))
            (setq y2  (+ (cadr ins) h  (* h 0.4)))
            (make-rect x1 y1 x2 y2 "CKT-LABELS")
            (setq t1cnt (1+ t1cnt))
          )
        )
        (setq i (1+ i))
      )
    )
  )

  ;; TASK 2: Find 250.7214 x 390.6014 rectangles and add "FB" at height 150
  (setq ss2 (ssget "X" '((0 . "LWPOLYLINE"))))
  (if ss2
    (progn
      (setq j 0)
      (repeat (sslength ss2)
        (setq ent2 (ssname ss2 j))
        (setq ed2  (entget ent2))
        (if (= (logand (cdr (assoc 70 ed2)) 1) 1)
          (progn
            (setq pts '())
            (foreach pair ed2
              (if (= (car pair) 10)
                (setq pts (append pts (list (cdr pair))))
              )
            )
            (if (= (length pts) 4)
              (progn
                (setq p0 (nth 0 pts)
                      p1 (nth 1 pts)
                      p2 (nth 2 pts)
                      p3 (nth 3 pts))
                (setq len01 (distance p0 p1)
                      len12 (distance p1 p2))
                (if (or
                      (and (< (abs (- len01 target-w)) tol)
                           (< (abs (- len12 target-h)) tol))
                      (and (< (abs (- len01 target-h)) tol)
                           (< (abs (- len12 target-w)) tol))
                    )
                  (progn
                    (setq cx (/ (+ (car p0)  (car p1)  (car p2)  (car p3))  4.0))
                    (setq cy (/ (+ (cadr p0) (cadr p1) (cadr p2) (cadr p3)) 4.0))
                    ;; height=150, center-justified on cx,cy
                    (make-text cx (- cy 75.0) 150.0 "FB" (cdr (assoc 8 ed2)))
                    (setq t2cnt (1+ t2cnt))
                  )
                )
              )
            )
          )
        )
        (setq j (1+ j))
      )
    )
  )

  (setvar "USERR1" (float t1cnt))
  (setvar "USERR2" (float t2cnt))
  (princ (strcat "\nDONE: Framed=" (itoa t1cnt) " CKT texts | FB-added=" (itoa t2cnt) " rectangles"))
  (princ)
)
